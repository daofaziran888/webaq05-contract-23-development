<template>
  <section class="page circulation">
    <div class="page-head"><h2>合同材料流转</h2></div>
    <section class="desk-panel" aria-labelledby="intake-title">
      <h3 id="intake-title">收件登记</h3>
      <div class="desk-actions">
        <button class="btn" type="button" @click="input = JSON.stringify(samplePacket, null, 2)">填入示例材料</button>
        <label>从文件选择 <input type="file" accept="application/json,.json" @change="chooseFile" /></label>
      </div>
      <label class="desk-field">材料 JSON
        <textarea v-model="input" rows="5" spellcheck="false" />
      </label>
      <button class="btn primary" type="button" @click="receive">登记材料</button>
    </section>

    <p v-if="message" class="desk-feedback" role="status">{{ message }}</p>

    <section id="handover-entry" class="desk-panel" aria-labelledby="handover-title">
      <h3 id="handover-title">交班续办核验</h3>
      <p class="desk-hint">核对到一半的收件文件会留在这里，关闭页面或换到另一标签后仍可继续。下一班从本入口凭真正的首次回执签出首档。</p>
      <label class="desk-field">当前经办
        <input v-model="actor" maxlength="80" placeholder="填写本次经办的姓名或工号" @change="rememberActor" />
      </label>
      <div v-if="checkedDrafts.length" class="resume-list">
        <article v-for="draft in checkedDrafts" :key="draft.id" class="resume-card" :class="{ active: activeDraft?.id === draft.id }">
          <h4>{{ draft.reference }} · 核对中</h4>
          <p>交付件摘要 {{ shortDigest(draft.copyDigest) }} · 回执摘要 {{ shortDigest(draft.receipt.copyDigest) }}</p>
          <p>回执收件时间 {{ displayTime(draft.receipt.acknowledgedAt) }} · 核对于 {{ displayTime(draft.checkedAt) }}</p>
          <p v-if="draft.note">现场说明 {{ draft.note }}</p>
          <p v-if="draftConflict(draft)" class="conflict" role="alert">{{ draftConflict(draft) }}</p>
          <div class="desk-actions">
            <button class="btn primary" type="button" :disabled="!!draftConflict(draft)" @click="completeDraft(draft)">
              用这次核对办结首次存档
            </button>
            <button class="btn" type="button" :disabled="!!draftConflict(draft)" @click="handOffDraft(draft)">
              生成下一班续办凭据
            </button>
            <button class="btn" type="button" @click="discardDraft(draft)">放弃这次核对</button>
          </div>
        </article>
      </div>
      <p v-else>没有待续办的核对草稿。</p>

      <div v-if="docket.handovers.length" class="resume-list">
        <article v-for="handover in docket.handovers" :key="handover.id" class="resume-card" :class="{ active: route.query.handover === handover.id }">
          <h4>{{ handover.reference }} · 交班核验凭据</h4>
          <p>核对人 {{ handover.checkedBy }} · 核对于 {{ displayTime(handover.checkedAt) }}</p>
          <p>首次回执摘要 {{ shortDigest(handover.receiptCopyDigest) }} · 收件时间 {{ displayTime(handover.receiptAcknowledgedAt) }}</p>
          <p v-if="handover.note">交班说明 {{ handover.note }}</p>
          <p v-if="handover.state === '已使用'">首档已由 {{ handover.archivedBy }} 于 {{ displayTime(handover.archivedAt) }} 签出。</p>
          <p v-else-if="handoverArchive(handover)" class="conflict">
            首档已由此前核对办结（{{ handoverArchive(handover)?.archivedBy || '其他经办' }}），这份凭据不能再出首档；请回到台账核对同一实件。
          </p>
          <p v-else-if="handover.state === '已失效'">这份凭据已经失效，请重新核验真正的首次回执。</p>
          <p v-else>待续办：请凭真正的首次回执原件签出首档，一份凭据只出一次首档。</p>
          <label class="desk-field">真正的首次回执
            <input type="file" accept="application/json,.json" :disabled="handover.state !== '待续办' || !!handoverArchive(handover)" @change="resumeFromHandover(handover, $event)" />
          </label>
          <button class="btn" type="button" @click="downloadHandover(handover)">下载交班核验凭据</button>
        </article>
      </div>
    </section>

    <section class="desk-panel" aria-labelledby="review-title">
      <h3 id="review-title">审阅记录</h3>
      <label v-if="docket.reviews.length" class="desk-field">合同与版本
        <select v-model="reviewKey" @change="reason = ''">
          <option value="">请选择材料</option>
          <option v-for="review in docket.reviews" :key="packetKey(review.packet)" :value="packetKey(review.packet)">
            {{ packetKey(review.packet) }} · {{ review.state }}
          </option>
        </select>
      </label>
      <p v-else>还没有登记的材料。</p>
      <template v-if="current">
        <p>交付对象 {{ current.packet.counterparty }}</p>
        <div class="desk-columns">
          <section aria-label="经办原件">
            <h4>经办原件</h4>
            <ContractSections :sections="current.packet.sections" show-scope />
          </section>
          <section aria-label="交付预览">
            <h4>交付预览</h4>
            <ContractSections v-if="visibleSections.length" :sections="visibleSections" />
            <p v-else>没有可交付正文。</p>
          </section>
        </div>
        <template v-if="current.state === '待审阅'">
          <button class="btn primary" type="button" @click="issueCurrent">签发给交付对象</button>
          <label class="desk-field">退回原因 <input v-model="reason" maxlength="1000" /></label>
          <button class="btn" type="button" @click="returnCurrent">退回材料</button>
        </template>
        <p v-else-if="current.reason">退回原因 {{ current.reason }}</p>
      </template>
    </section>

    <section class="desk-panel" aria-labelledby="delivery-title">
      <h3 id="delivery-title">签发和归档</h3>
      <RouterLink to="/delivery-reader">打开交付件查验页</RouterLink>
      <label v-if="docket.deliveries.length" class="desk-field">签发编号
        <select v-model="deliveryKey">
          <option value="">请选择签发件</option>
          <option v-for="item in docket.deliveries" :key="item.copy.reference" :value="item.copy.reference">
            {{ item.copy.reference }} · {{ item.copy.counterparty }}
          </option>
        </select>
      </label>
      <p v-else>还没有签发件。</p>
      <article v-if="delivery" aria-label="交付件">
        <p>{{ delivery.copy.reference }} · {{ delivery.copy.counterparty }}</p>
        <ContractSections :sections="delivery.copy.sections" />
        <p v-if="delivery.acknowledgedAt">已登记收件回执<span v-if="delivery.receipt">（文件已核对）</span></p>
        <p v-if="delivery.archivedAt">已归档<span v-if="delivery.archive">（存档凭据 {{ shortDigest(delivery.archive.id) }}）</span></p>
        <div class="desk-actions">
          <button class="btn" type="button" @click="downloadCopy(delivery.copy)">下载交付件</button>
          <button class="btn" type="button" :disabled="!!delivery.acknowledgedAt" @click="markReceived">手工登记收件回执</button>
          <label>核对收件回执文件 <input type="file" accept="application/json,.json" :disabled="!!delivery.archivedAt" @change="checkReceiptFile" /></label>
          <button class="btn" type="button" :disabled="!delivery.acknowledgedAt || !!delivery.archivedAt" @click="markArchived">归档交付件</button>
        </div>
        <p v-if="deliveryStateOf(delivery).receiptAcknowledgedAt" class="desk-hint">
          当前凭据：交付件 {{ shortDigest(delivery.copyDigest ?? '') }} · 回执 {{ shortDigest(delivery.receipt?.copyDigest ?? '') }} ·
          收件 {{ displayTime(delivery.acknowledgedAt) }} · 存档 {{ displayTime(delivery.archivedAt) }}
        </p>
      </article>
      <section v-if="delivery" aria-labelledby="supplement-title">
        <h4 id="supplement-title">补充签收</h4>
        <p class="desk-hint">补充件的回执只作待复核记录，不改变首次正式回执，也不会替换首次交付件。</p>
        <label>载入补充签收回执 <input type="file" accept="application/json,.json" @change="checkSupplementFile" /></label>
        <ul v-if="delivery.supplements.length" class="reply-list">
          <li v-for="supplement in delivery.supplements" :key="supplement.id">
            <p>{{ supplement.state }} · 回执 {{ shortDigest(supplement.receipt.copyDigest) }} · 收件 {{ displayTime(supplement.receipt.acknowledgedAt) }}</p>
            <p v-if="supplement.withdrawal">撤回理由（仅供经办）{{ supplement.withdrawal.reason }}</p>
            <form v-if="supplement.state === '待复核'" @submit.prevent="withdraw(supplement, $event)">
              <label>撤回理由 <input name="reason" required maxlength="500" /></label>
              <button class="btn" type="submit">撤回这份补充签收</button>
            </form>
          </li>
        </ul>
      </section>
    </section>
    <section class="desk-panel" aria-labelledby="dispatch-title">
      <h3 id="dispatch-title">交接批次</h3>
      <form v-if="docket.deliveries.length" @submit.prevent="createDispatch">
        <label class="desk-field">交接批号 <input v-model="dispatchId" required maxlength="48" /></label>
        <fieldset>
          <legend>选入签发件</legend>
          <div v-for="item in docket.deliveries" :key="item.copy.reference">
            <label><input v-model="dispatchReferences" type="checkbox" :value="item.copy.reference" /> {{ item.copy.reference }} · {{ item.copy.counterparty }}</label>
          </div>
        </fieldset>
        <button class="btn" type="submit">登记交接批次</button>
      </form>
      <p v-else>签发后可将多份材料整理为一个交接包。</p>
      <ul class="reply-list">
        <li v-for="item in docket.dispatches" :key="item.id">
          {{ item.id }} · {{ item.recipient }} · {{ item.references.length }} 份
          <button class="btn" type="button" @click="exportDispatch(item.id)">下载交接包</button>
        </li>
      </ul>
    </section>
    <section v-if="delivery" class="desk-panel" aria-labelledby="reply-title">
      <h3 id="reply-title">办理修订回传</h3>
      <label>选择修订回传文件 <input type="file" accept="application/json,.json" @change="readReplyFile" /></label>
      <p v-if="!replies.length">此签发件没有登记回传。</p>
      <ul v-else class="reply-list">
        <li v-for="reply in replies" :key="JSON.stringify(reply.edit)">
          <p>{{ reply.edit.sectionId }} · {{ reply.edit.replacement }}</p>
          <button v-if="reply.nextReference" class="btn" type="button" @click="reviewKey = reply.nextReference || ''">打开后续材料</button>
          <form v-else @submit.prevent="revise(reply.edit, $event)">
            <label>后续版本 <input name="version" required maxlength="48" /></label>
            <button class="btn" type="submit">创建后续材料</button>
          </form>
        </li>
      </ul>
    </section>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { listRows } from '@/data/local-store'
import ContractSections from '@/components/ContractSections.vue'
import {
  acknowledge, archiveCopy, checkConflict, completeCheckDraft, counterpartySections, createRevisedPacket, deliveryState,
  digestOf, downloadCopy, downloadDispatch, downloadJson, dropCheckDraft, findDelivery, findHandover,
  issue, loadDocket, packetKey, prepareHandover, readPacket, recordSupplement, register,
  registerDispatch, resumeHandover, returnForChange, samplePacket, saveCheckDraft, saveReturnedEdit, updateDocket,
  verifyReceipt, verifyReturnedEdit, withdrawSupplement,
} from '@/domain/material-circulation'
import type {
  Docket, HandoverCredential, ReceiptCheckDraft, ReturnedEdit, Supplement,
} from '@/domain/material-circulation'

const actor = ref('')
const docket = ref<Docket>({ reviews: [], deliveries: [], replies: [], dispatches: [], drafts: [], handovers: [] })
const route = useRoute()
const input = ref('')
const message = ref('')
const reason = ref('')
const reviewKey = ref('')
const deliveryKey = ref('')
const dispatchId = ref('')
const dispatchReferences = ref<string[]>([])
const current = computed(() => docket.value.reviews.find(review => packetKey(review.packet) === reviewKey.value))
const visibleSections = computed(() => current.value ? counterpartySections(current.value.packet) : [])
const delivery = computed(() => docket.value.deliveries.find(item => item.copy.reference === deliveryKey.value))

const replies = computed(() => docket.value.replies.filter(item => item.edit.reference === deliveryKey.value))
const checkedDrafts = computed(() => docket.value.drafts.filter(item => item.state === '核对中'))
const activeDraft = computed(() => checkedDrafts.value.find(item => item.reference === deliveryKey.value))

function operator(): string {
  return actor.value.trim() || '未署名经办'
}

function rememberActor() {
  try {
    if (actor.value.trim()) localStorage.setItem('contract-review-desk:circulation:actor', actor.value.trim())
  } catch {
    /* 本地存储不可用时只保留在本次页面 */
  }
}

function displayTime(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isFinite(date.valueOf()) ? date.toISOString().replace('T', ' ').slice(0, 19) + 'Z' : value
}

function shortDigest(value: string | null | undefined): string {
  if (!value) return '—'
  return value.length > 16 ? `${value.slice(0, 16)}…` : value
}

function deliveryStateOf(item: { copy: { reference: string }; acknowledgedAt: string | null; archivedAt: string | null; receipt?: { acknowledgedAt: string }; supplements?: Supplement[] }) {
  const live = findDelivery(docket.value, item.copy.reference)
  return deliveryState(live)
}

function draftConflict(draft: ReceiptCheckDraft): string | null {
  try {
    return checkConflict(findDelivery(docket.value, draft.reference), draft)
  } catch (error) {
    return error instanceof Error ? error.message : '这次回执检查无法核对'
  }
}

function handoverArchive(handover: HandoverCredential) {
  try {
    const live = findDelivery(docket.value, handover.reference)
    return live.archive
  } catch {
    return null
  }
}

function refresh() {
  try {
    docket.value = loadDocket(localStorage)
  } catch {
    message.value = '本地材料记录无法读取，请保留原记录以备核查。'
  }
}

function prepareSource() {
  const contract = route.query.contract
  if (typeof contract !== 'string' || !contract) return
  const rows = listRows('clause').filter(row => row['文档编号'] === contract && row.status === '已核准')
  if (!rows.length) {
    message.value = '这份合同没有已核准条款。'
    return
  }
  input.value = JSON.stringify({
    documentId: contract,
    revision: '',
    counterparty: '',
    sections: rows.map(row => ({
      id: `clause-${row.id}`,
      text: String(row['条款正文'] ?? ''),
      format: '正文',
      scope: '仅供经办',
    })),
  }, null, 2)
  message.value = '已载入核准条款。请确认版本、交付对象及每段的阅览范围。'
}

onMounted(() => {
  refresh()
  prepareSource()
  try {
    actor.value = localStorage.getItem('contract-review-desk:circulation:actor') ?? ''
  } catch {
    actor.value = ''
  }
  const focus = typeof route.query.handover === 'string' ? route.query.handover : ''
  if (focus) {
    const handover = findHandover(docket.value, focus)
    if (handover) {
      deliveryKey.value = handover.reference
      message.value = `已打开 ${handover.reference} 的交班核验入口。`
    }
  }
  window.addEventListener('storage', refresh)
  window.addEventListener('focus', refresh)
})
onUnmounted(() => {
  window.removeEventListener('storage', refresh)
  window.removeEventListener('focus', refresh)
})

async function chooseFile(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  if (!file) return
  try {
    if (file.size > 256 * 1024) throw new Error('材料超过 256 KiB')
    input.value = await file.text()
    message.value = '文件已载入，确认内容后登记。'
  } catch (error) {
    message.value = error instanceof Error ? error.message : '文件无法读取'
  } finally {
    target.value = ''
  }
}

function change(action: (current: Docket) => void, feedback: string): boolean {
  try {
    docket.value = updateDocket(localStorage, action)
    message.value = feedback
    return true
  } catch (error) {
    message.value = error instanceof Error ? error.message : '材料无法办理'
    return false
  }
}

function receive() {
  let key = ''
  if (change(data => {
    const packet = readPacket(input.value)
    register(data, packet)
    key = packetKey(packet)
  }, '材料已登记。')) {
    reviewKey.value = key
    reason.value = ''
    input.value = ''
  }
}

function issueCurrent() {
  if (change(data => issue(data, reviewKey.value, new Date().toISOString()), '交付件已签发。')) {
    deliveryKey.value = reviewKey.value
  }
}

function returnCurrent() {
  if (change(data => returnForChange(data, reviewKey.value, reason.value), '材料已退回。')) reason.value = ''
}

async function checkReceiptFile(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  const copy = delivery.value?.copy
  if (!copy || !file) return
  const reference = copy.reference
  try {
    if (file.size > 8192) throw new Error('收件回执文件超过 8 KiB')
    const receipt = await verifyReceipt(await file.text(), copy)
    const copyDigest = await digestOf(copy)
    if (deliveryKey.value !== reference) throw new Error('选中的签发件已改变，请重新选择回执文件')
    change(data => {
      // 不直接改台账：先把这次核对存成草稿，并记下检查开始时的凭据基线。
      const live = findDelivery(data, reference)
      const note = window.prompt('这次核对对应哪份实际交付件（可留空）', '首次交付件') ?? ''
      saveCheckDraft(data, {
        reference,
        copyDigest,
        receipt,
        checkedAt: new Date().toISOString(),
        checkedBy: actor.value.trim() || '未署名经办',
        note,
        base: deliveryState(live),
      })
    }, '收件回执已核对并暂存，可续办后再正式登记。')
  } catch (error) {
    message.value = error instanceof Error ? error.message : '收件回执无法核对'
  } finally {
    target.value = ''
  }
}

async function readReplyFile(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  const copy = delivery.value?.copy
  if (!copy || !file) return
  try {
    if (file.size > 16 * 1024) throw new Error('修订回传文件超过 16 KiB')
    const edit = await verifyReturnedEdit(await file.text(), copy)
    if (deliveryKey.value !== copy.reference) throw new Error('签发件已切换，请重新选择回传文件')
    change(data => saveReturnedEdit(data, edit), '修订回传已登记。')
  } catch (error) {
    message.value = error instanceof Error ? error.message : '修订回传无法办理'
  } finally {
    target.value = ''
  }
}

function revise(edit: ReturnedEdit, event: Event) {
  const form = event.target as HTMLFormElement
  const version = String(new FormData(form).get('version') ?? '')
  let next = ''
  if (change(data => { next = createRevisedPacket(data, edit, version) }, '后续材料已登记，等待审阅。')) {
    reviewKey.value = next
    reason.value = ''
  }
}

function createDispatch() {
  if (change(data => registerDispatch(data, dispatchId.value, dispatchReferences.value, new Date().toISOString()), '交接批次已登记。')) {
    dispatchId.value = ''
    dispatchReferences.value = []
  }
}

function exportDispatch(id: string) {
  try {
    downloadDispatch(loadDocket(localStorage), id)
  } catch (error) {
    message.value = error instanceof Error ? error.message : '交接包无法下载'
  }
}

function markReceived() {
  change(data => acknowledge(data, deliveryKey.value, new Date().toISOString()), '收件回执已登记。')
}

function markArchived() {
  let name = ''
  try {
    name = operator()
  } catch (error) {
    message.value = error instanceof Error ? error.message : '请填写当前经办'
    return
  }
  change(data => archiveCopy(data, deliveryKey.value, new Date().toISOString(), name), '交付件已归档。')
}

function completeDraft(draft: ReceiptCheckDraft) {
  let name = ''
  try {
    name = operator()
  } catch (error) {
    message.value = error instanceof Error ? error.message : '请填写当前经办'
    return
  }
  if (change(data => {
    completeCheckDraft(data, draft.id, name, new Date().toISOString())
  }, `${draft.reference} 的首次存档已办结。`)) {
    deliveryKey.value = draft.reference
  }
}

function handOffDraft(draft: ReceiptCheckDraft) {
  const name = actor.value.trim() || '未署名经办'
  const note = window.prompt('给下一班的现场说明（可留空）', '第一标签已核对真正首次回执，待下一班凭原件签出首档') ?? ''
  if (change(data => {
    prepareHandover(data, draft.id, name, new Date().toISOString(), note)
  }, '交班核验凭据已生成，待下一班续办。')) {
    const created = docket.value.handovers[docket.value.handovers.length - 1]
    if (created) downloadHandover(created)
  }
}

function discardDraft(draft: ReceiptCheckDraft) {
  change(data => dropCheckDraft(data, draft.id), '这次核对草稿已放弃，台账未改变。')
}

async function resumeFromHandover(handover: HandoverCredential, event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  if (!file) return
  let name = ''
  try {
    name = operator()
  } catch (error) {
    message.value = error instanceof Error ? error.message : '请填写当前经办'
    target.value = ''
    return
  }
  try {
    if (file.size > 8192) throw new Error('收件回执文件超过 8 KiB')
    const receiptInput = await file.text()
    if (change(data => {
      const current = findHandover(data, handover.id)
      if (!current) throw new Error('没有找到这份交班核验凭据')
      resumeHandover(data, handover.id, receiptInput, {
        checkedAt: new Date().toISOString(), checkedBy: name, note: handover.note,
      }, name, new Date().toISOString())
    }, `${handover.reference} 已凭首次回执签出首档。`)) {
      deliveryKey.value = handover.reference
    }
  } catch (error) {
    message.value = error instanceof Error ? error.message : '续办凭据无法办理'
  } finally {
    target.value = ''
  }
}

function downloadHandover(handover: HandoverCredential) {
  downloadJson(handover, `${handover.reference.replace('/', '-')}-handover.json`)
}

async function checkSupplementFile(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  const copy = delivery.value?.copy
  if (!copy || !file) return
  const reference = copy.reference
  try {
    if (file.size > 8192) throw new Error('补充签收回执文件超过 8 KiB')
    const receipt = await verifyReceipt(await file.text(), copy)
    change(data => recordSupplement(data, reference, receipt, actor.value.trim() || '未署名经办', new Date().toISOString()),
      '补充签收已登记为待复核，不影响首次正式回执。')
  } catch (error) {
    message.value = error instanceof Error ? error.message : '补充签收回执无法核对'
  } finally {
    target.value = ''
  }
}

function withdraw(supplement: Supplement, event: Event) {
  const form = event.target as HTMLFormElement
  const reason = String(new FormData(form).get('reason') ?? '')
  change(data => withdrawSupplement(data, supplement.id, reason, actor.value.trim() || '未署名经办', new Date().toISOString()),
    '补充签收已撤回，撤回理由只留在经办记录。')
}
</script>

<style scoped>
.circulation { max-width: 72rem; }
.desk-panel { margin-block: 1rem; padding: 1rem; border: 1px solid #d7dee8; border-radius: .5rem; background: white; }
.desk-panel h3 { margin: 0 0 .8rem; }
.desk-actions { display: flex; align-items: center; flex-wrap: wrap; gap: .6rem; }
.desk-field { display: grid; gap: .35rem; margin-block: .75rem; max-width: 44rem; }
.desk-field textarea, .desk-field input, .desk-field select { font: inherit; padding: .5rem; border: 1px solid #aab5c3; border-radius: .3rem; width: 100%; }
.desk-columns { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); gap: 1rem; margin-block: .75rem; }
.desk-columns section { padding: .7rem; background: #f6f8fa; border-radius: .3rem; }
.desk-columns h4 { margin: 0; }
.desk-feedback { padding: .7rem; background: #eef4fc; }
.reply-list { padding-inline-start: 1.5rem; }
</style>
