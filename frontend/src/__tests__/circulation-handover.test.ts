// @ts-nocheck
/**
 * 合同材料流转 —— 回执核对续办与双窗口验收
 *
 * 场景：
 *   标签一正在核对 R1 初次交付的实际收件文件，尚未正式登记。
 *   标签二收到 R2 正确回执，并收到对 R1 补充签收的撤回。
 *   两班次需要在同一工作台续办：R1 首档、R2 出件，且两处凭据同步到同一实件。
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import {
  completeCheckDraft,
  deliveryState,
  digestOf,
  findDelivery,
  issue,
  loadDocket,
  makeReceipt,
  prepareHandover,
  readCopy,
  recordSupplement,
  register,
  resumeHandover,
  saveCheckDraft,
  verifyReceipt,
  withdrawSupplement,
  checkConflict,
} from '@/domain/material-circulation'
import type { Docket } from '@/domain/material-circulation'
import CirculationView from '@/views/CirculationView.vue'

const STORAGE_KEY = 'contract-review-desk:circulation:v1'

function emptyDocket(): Docket {
  return { reviews: [], deliveries: [], replies: [], dispatches: [], drafts: [], handovers: [] }
}

function seedIssued(): { docket: Docket; r1: ReturnType<Docket['deliveries']['find']>; r2: unknown } {
  const docket = emptyDocket()
  const base = {
    counterparty: '北岭设备合作方',
    sections: [
      { id: 'delivery', text: '验收件周五 16 时交接', format: '重点', scope: '对方可阅' },
      { id: 'note', text: '经办律师另行确认备用验收人', format: '强调', scope: '仅供经办' },
    ],
  }
  register(docket, { documentId: 'HT-041', revision: 'R1', ...base })
  register(docket, { documentId: 'HT-041', revision: 'R2', ...base })
  const issuedAt = '2026-12-11T01:00:00.000Z'
  issue(docket, 'HT-041/R1', issuedAt)
  issue(docket, 'HT-041/R2', issuedAt)
  return { docket, r1: findDelivery(docket, 'HT-041/R1'), r2: findDelivery(docket, 'HT-041/R2') }
}

function save(storage: Storage, docket: Docket) {
  storage.setItem(STORAGE_KEY, JSON.stringify(docket))
}

describe('回执核对草稿与续办', () => {
  let storage: Storage

  beforeEach(() => {
    storage = window.localStorage
    storage.clear()
    vi.stubGlobal('localStorage', storage)
  })

  it('核对到一半只留草稿，台账状态不变', async () => {
    const { docket, r1 } = seedIssued()
    save(storage, docket)
    const receipt = await makeReceipt(r1.copy)
    const before = deliveryState(r1)

    const booked = loadDocket(storage)
    const draft = saveCheckDraft(booked, {
      reference: 'HT-041/R1',
      copyDigest: await digestOf(r1.copy),
      receipt,
      checkedAt: '2026-12-11T02:00:00.000Z',
      checkedBy: '甲',
      note: '第一标签核对实际首次回执',
      base: deliveryState(findDelivery(booked, 'HT-041/R1')),
    })
    storage.setItem(STORAGE_KEY, JSON.stringify(booked))

    const reopened = loadDocket(storage)
    expect(reopened.drafts).toHaveLength(1)
    expect(reopened.drafts[0].id).toBe(draft.id)
    expect(reopened.drafts[0].state).toBe('核对中')
    expect(deliveryState(findDelivery(reopened, 'HT-041/R1'))).toEqual(before)
    expect(findDelivery(reopened, 'HT-041/R1').acknowledgedAt).toBeNull()
    expect(findDelivery(reopened, 'HT-041/R1').archivedAt).toBeNull()
  })

  it('另一笔签收后，过期草稿不能照原样办结', async () => {
    const { docket, r1 } = seedIssued()
    save(storage, docket)
    const first = await makeReceipt(r1.copy)

    const tab1 = loadDocket(storage)
    const draft = saveCheckDraft(tab1, {
      reference: 'HT-041/R1',
      copyDigest: await digestOf(r1.copy),
      receipt: first,
      checkedAt: '2026-12-11T02:00:00.000Z',
      checkedBy: '甲',
      note: '',
      base: deliveryState(findDelivery(tab1, 'HT-041/R1')),
    })
    storage.setItem(STORAGE_KEY, JSON.stringify(tab1))

    // 标签二先正式办结同一签发件的首档。
    const tab2 = loadDocket(storage)
    const second = { ...first, acknowledgedAt: '2026-12-11T02:05:00.000Z' }
    completeCheckDraft(tab2, saveCheckDraft(tab2, {
      reference: 'HT-041/R1',
      copyDigest: await digestOf(r1.copy),
      receipt: second,
      checkedAt: '2026-12-11T02:04:00.000Z',
      checkedBy: '乙',
      note: '',
      base: deliveryState(findDelivery(tab2, 'HT-041/R1')),
    }).id, '乙', '2026-12-11T02:06:00.000Z')
    storage.setItem(STORAGE_KEY, JSON.stringify(tab2))

    // 标签一带着旧草稿回来：必须提示冲突，不能重复出具凭据。
    const reopened = loadDocket(storage)
    const stale = reopened.drafts.find(item => item.id === draft.id)
    expect(checkConflict(findDelivery(reopened, 'HT-041/R1'), stale)).toMatch(/另一笔签收|另一份收件回执|已办结/)
    expect(() => completeCheckDraft(reopened, draft.id, '甲', '2026-12-11T02:10:00.000Z')).toThrow()
    expect(reopened.deliveries.filter(item => item.archivedAt)).toHaveLength(1)
  })

  it('路线一办结后，另一班从交班入口只能核回已办首档', async () => {
    const { docket, r1 } = seedIssued()
    save(storage, docket)
    const receipt = await makeReceipt(r1.copy)
    const copyDigest = await digestOf(r1.copy)

    // 第一班核对到一半，先出一份交班凭据，再直接办结首档。
    const tab1 = loadDocket(storage)
    const draft = saveCheckDraft(tab1, {
      reference: 'HT-041/R1', copyDigest, receipt,
      checkedAt: '2026-12-11T02:00:00.000Z', checkedBy: '甲', note: '',
      base: deliveryState(findDelivery(tab1, 'HT-041/R1')),
    })
    const handover = prepareHandover(tab1, draft.id, '甲', '2026-12-11T02:09:00.000Z', '交下一班')
    const archive = completeCheckDraft(tab1, draft.id, '甲', '2026-12-11T02:10:00.000Z')
    storage.setItem(STORAGE_KEY, JSON.stringify(tab1))

    // 下一班持真正首次回执重开原交班核验入口：不能重复出具第二份首档。
    const tab2 = loadDocket(storage)
    expect(() => resumeHandover(tab2, handover.id, JSON.stringify(receipt), {
      checkedAt: '2026-12-11T03:00:00.000Z', checkedBy: '乙', note: '',
    }, '乙', '2026-12-11T03:01:00.000Z')).toThrow(/已经归档/)
    storage.setItem(STORAGE_KEY, JSON.stringify(tab2))

    const view = loadDocket(storage)
    expect(view.deliveries.filter(item => item.archive).map(item => item.archive.id)).toEqual([archive.id])
    expect(view.deliveries.filter(item => item.archivedAt)).toHaveLength(1)
  })

  it('续办凭据只能出一份首档，且不接受补充件回执替换首次回执', async () => {
    const { docket, r1 } = seedIssued()
    save(storage, docket)
    const first = await makeReceipt(r1.copy)
    const copyDigest = await digestOf(r1.copy)

    const tab1 = loadDocket(storage)
    const draft = saveCheckDraft(tab1, {
      reference: 'HT-041/R1', copyDigest, receipt: first,
      checkedAt: '2026-12-11T02:00:00.000Z', checkedBy: '甲', note: '现场核验',
      base: deliveryState(findDelivery(tab1, 'HT-041/R1')),
    })
    const handover = prepareHandover(tab1, draft.id, '甲', '2026-12-11T02:20:00.000Z', '交下一班')
    storage.setItem(STORAGE_KEY, JSON.stringify(tab1))

    // 补充件的回执（收件时间不同）不能替换首次回执。
    const supplementReceipt = { ...first, acknowledgedAt: '2026-12-11T02:15:00.000Z' }
    const tab2 = loadDocket(storage)
    expect(() => resumeHandover(tab2, handover.id, JSON.stringify(supplementReceipt), {
      checkedAt: '2026-12-11T03:00:00.000Z', checkedBy: '乙', note: '',
    }, '乙', '2026-12-11T03:01:00.000Z')).toThrow(/首次回执/)

    const issued = resumeHandover(tab2, handover.id, JSON.stringify(first), {
      checkedAt: '2026-12-11T03:00:00.000Z', checkedBy: '乙', note: '',
    }, '乙', '2026-12-11T03:02:00.000Z')
    storage.setItem(STORAGE_KEY, JSON.stringify(tab2))
    expect(issued.reference).toBe('HT-041/R1')
    expect(issued.receiptAcknowledgedAt).toBe(first.acknowledgedAt)

    const third = loadDocket(storage)
    expect(() => resumeHandover(third, handover.id, JSON.stringify(first), {
      checkedAt: '2026-12-11T04:00:00.000Z', checkedBy: '丙', note: '',
    }, '丙', '2026-12-11T04:01:00.000Z')).toThrow(/已经用掉|已经归档/)
    expect(third.deliveries.filter(item => item.archive)).toHaveLength(1)
  })

  it('补充签收撤回只留在经办记录，不能替换首次回执', async () => {
    const { docket, r1 } = seedIssued()
    save(storage, docket)
    const first = await makeReceipt(r1.copy)
    const copyDigest = await digestOf(r1.copy)

    const tab = loadDocket(storage)
    const delivery = findDelivery(tab, 'HT-041/R1')
    const supplement = recordSupplement(tab, 'HT-041/R1', { ...first, acknowledgedAt: '2026-12-11T02:15:00.000Z' }, '乙', '2026-12-11T02:16:00.000Z')
    const draft = saveCheckDraft(tab, {
      reference: 'HT-041/R1', copyDigest, receipt: { ...first, acknowledgedAt: '2026-12-11T02:15:00.000Z' },
      checkedAt: '2026-12-11T02:16:00.000Z', checkedBy: '乙', note: '', supplementId: supplement.id,
      base: deliveryState(delivery),
    })
    withdrawSupplement(tab, supplement.id, '对方误发，仅撤补充件', '丙', '2026-12-11T02:30:00.000Z')
    expect(delivery.acknowledgedAt).toBeNull()
    expect(delivery.supplements[0].withdrawal.reason).toBe('对方误发，仅撤补充件')

    storage.setItem(STORAGE_KEY, JSON.stringify(tab))
    const reopened = loadDocket(storage)
    const stale = reopened.drafts.find(item => item.id === draft.id)
    const reason = checkConflict(findDelivery(reopened, 'HT-041/R1'), stale)
    expect(typeof reason).toBe('string')
    expect(reason).toMatch(/补充签收已撤回/)
    expect(() => completeCheckDraft(reopened, draft.id, '丙', '2026-12-11T02:40:00.000Z')).toThrow(/撤回/)
    expect(reopened.deliveries[0].acknowledgedAt).toBeNull()
    expect(reopened.deliveries[0].archivedAt).toBeNull()
  })

  it('R2 独立办结，不受 R1 补充件撤回影响，且两处凭据同步', async () => {
    const { docket, r1, r2 } = seedIssued()
    save(storage, docket)
    const r2Receipt = await makeReceipt(r2.copy)

    const tab2 = loadDocket(storage)
    const supplement = recordSupplement(tab2, 'HT-041/R1',
      { ...(await makeReceipt(r1.copy)), acknowledgedAt: '2026-12-11T02:15:00.000Z' }, '乙', '2026-12-11T02:16:00.000Z')
    withdrawSupplement(tab2, supplement.id, '只撤补充件', '乙', '2026-12-11T02:30:00.000Z')
    const r2Draft = saveCheckDraft(tab2, {
      reference: 'HT-041/R2',
      copyDigest: await digestOf(r2.copy),
      receipt: r2Receipt,
      checkedAt: '2026-12-11T02:31:00.000Z', checkedBy: '乙', note: '',
      base: deliveryState(findDelivery(tab2, 'HT-041/R2')),
    })
    const r2Archive = completeCheckDraft(tab2, r2Draft.id, '乙', '2026-12-11T02:32:00.000Z')
    storage.setItem(STORAGE_KEY, JSON.stringify(tab2))

    const view = loadDocket(storage)
    expect(r2Archive.reference).toBe('HT-041/R2')
    expect(findDelivery(view, 'HT-041/R2').archivedAt).toBeTruthy()
    expect(findDelivery(view, 'HT-041/R1').acknowledgedAt).toBeNull()
    expect(findDelivery(view, 'HT-041/R1').archivedAt).toBeNull()

    // 第二份 R2 凭据不允许重复出具。
    const retry = { ...r2Receipt, acknowledgedAt: '2026-12-11T02:33:00.000Z' }
    const r2Digest = await digestOf(r2.copy)
    expect(() => completeCheckDraft(view, r2Draft.id, '乙', '2026-12-11T02:34:00.000Z')).toThrow(/重复|已经办结/)
    expect(() => saveCheckDraft(view, {
      reference: 'HT-041/R2', copyDigest: r2Digest, receipt: retry,
      checkedAt: '2026-12-11T02:33:00.000Z', checkedBy: '丁', note: '',
      base: deliveryState(findDelivery(view, 'HT-041/R2')),
    })).not.toThrow()
    expect(() => completeCheckDraft(view, view.drafts[view.drafts.length - 1].id, '丁', '2026-12-11T02:35:00.000Z'))
      .toThrow(/归档|已由另一笔/)
    expect(view.deliveries.filter(item => item.archive)).toHaveLength(1)
  })

  it('交付件查验页用同一副本生成的回执在台账核验通过', async () => {
    const { docket, r1 } = seedIssued()
    save(storage, docket)
    const copy = readCopy(JSON.stringify(r1.copy))
    const receipt = await makeReceipt(copy)
    const reopened = loadDocket(storage)
    const live = findDelivery(reopened, 'HT-041/R1')
    await expect(verifyReceipt(JSON.stringify(receipt), live.copy))
      .resolves.toMatchObject({ reference: 'HT-041/R1', copyDigest: receipt.copyDigest })
  })
})

describe('CirculationView 刷新后仍能续办', () => {
  it('打开交班入口时选中对应签发件并显示核对草稿', async () => {
    const storage = window.localStorage
    storage.clear()
    const { docket, r1 } = seedIssued()
    const receipt = await makeReceipt(r1.copy)
    const draft = saveCheckDraft(docket, {
      reference: 'HT-041/R1', copyDigest: await digestOf(r1.copy), receipt,
      checkedAt: '2026-12-11T02:00:00.000Z', checkedBy: '甲', note: '', base: deliveryState(r1),
    })
    const handover = prepareHandover(docket, draft.id, '甲', '2026-12-11T02:20:00.000Z', '交下一班')
    storage.setItem(STORAGE_KEY, JSON.stringify(docket))

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/circulation', name: 'circulation', component: CirculationView }],
    })
    await router.push({ path: '/circulation', query: { handover: handover.id } })
    await router.isReady()
    const wrapper = mount(CirculationView, { global: { plugins: [router] } })
    await flushPromises()

    expect(wrapper.find('#handover-entry').exists()).toBe(true)
    expect(wrapper.text()).toContain('HT-041/R1')
    expect(wrapper.text()).toContain('核对中')
    expect(wrapper.text()).toContain('交班核验凭据')
    wrapper.unmount()
  })
})
