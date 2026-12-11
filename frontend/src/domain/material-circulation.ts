export const formats = ['正文', '强调', '重点', '删除线'] as const
export const scopes = ['对方可阅', '仅供经办'] as const
const storageKey = 'contract-review-desk:circulation:v1'
const maxIntakeSize = 256 * 1024
const maxReceiptSize = 8 * 1024

export type Format = (typeof formats)[number]
export type Scope = (typeof scopes)[number]
export type Section = { id: string; text: string; format: Format; scope: Scope }
export type Packet = {
  documentId: string
  revision: string
  counterparty: string
  sections: Section[]
}
export type Review = { packet: Packet; state: '待审阅' | '已签发' | '已退回'; reason: string }
export type Copy = {
  reference: string
  documentId: string
  revision: string
  counterparty: string
  sections: Section[]
  issuedAt: string
}
export type Receipt = { reference: string; copyDigest: string; acknowledgedAt: string }
export type Supplement = {
  id: string
  receipt: Receipt
  state: '待复核' | '已确认' | '已撤回'
  recordedAt: string
  recordedBy: string
  withdrawal: { reason: string; withdrawnAt: string; withdrawnBy: string } | null
}
export type ArchiveCredential = {
  id: string
  reference: string
  copyDigest: string
  archivedAt: string
  archivedBy: string
  receiptAcknowledgedAt: string
  receiptCopyDigest: string
}
export type Delivery = {
  copy: Copy
  acknowledgedAt: string | null
  archivedAt: string | null
  receipt?: Receipt
  supplements: Supplement[]
  archive: ArchiveCredential | null
  copyDigest?: string
}
export type ReturnedEdit = { reference: string; copyDigest: string; sectionId: string; replacement: string }
export type ReplyRecord = { edit: ReturnedEdit; nextReference: string | null }
export type Dispatch = {
  id: string
  recipient: string
  references: string[]
  createdAt: string
}

/** 签发件当前的收件与存档凭据，供台账和续办窗口比对同一实件。 */
export type DeliveryState = {
  acknowledgedAt: string | null
  archivedAt: string | null
  receiptAcknowledgedAt: string | null
  supplementCount: number
}

/**
 * 核对到一半的回执草稿：同一工作台关闭或换标签后仍能续办。
 * copyDigest 把草稿钉在实际交付件的正文摘要上，续办窗口据此确认对应关系。
 */
export type ReceiptCheckDraft = {
  id: string
  reference: string
  copyDigest: string
  receipt: Receipt
  checkedAt: string
  checkedBy: string
  note: string
  base: DeliveryState
  state: '核对中' | '已办' | '已失效'
  archiveId: string | null
  /** 若这次检查用的是补充签收，记下其编号，便于在撤回后判定不能照原样办结。 */
  supplementId?: string | null
}

export type HandoverCredential = {
  id: string
  reference: string
  copyDigest: string
  receiptCopyDigest: string
  receiptAcknowledgedAt: string
  checkedAt: string
  checkedBy: string
  note: string
  state: '待续办' | '已使用' | '已失效'
  /** 已使用后新的复核人补录实际首次回执的时间。 */
  actualReceiptAcknowledgedAt: string | null
  archivedAt: string | null
  archivedBy: string | null
}

export type Docket = {
  reviews: Review[]
  deliveries: Delivery[]
  replies: ReplyRecord[]
  dispatches: Dispatch[]
  drafts: ReceiptCheckDraft[]
  handovers: HandoverCredential[]
}

export const samplePacket: Packet = {
  documentId: 'HT-041', revision: 'R1', counterparty: '北岭设备合作方',
  sections: [
    { id: 'delivery', text: '验收件周五 16 时交接', format: '重点', scope: '对方可阅' },
    { id: 'legal-note', text: '经办律师另行确认备用验收人', format: '强调', scope: '仅供经办' },
  ],
}

function text(value: unknown, label: string, maximum: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) {
    throw new Error(`${label}需要填写，且最多 ${maximum} 个字符`)
  }
  return value.trim()
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label}无效`)
  return value as Record<string, unknown>
}

function editionId(value: unknown, label: string): string {
  const id = text(value, label, 48)
  if (!/^[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*$/.test(id)) throw new Error(`${label}只能使用字母、数字、点、连字符和下划线`)
  return id
}

function parseDocument(input: string, label: string, maxSize = maxIntakeSize): Record<string, unknown> {
  if (new TextEncoder().encode(input).length > maxSize) throw new Error(`${label}超过 ${Math.round(maxSize / 1024)} KiB`)
  let value: unknown
  try {
    value = JSON.parse(input)
  } catch {
    throw new Error(`${label}需要使用 JSON 格式`)
  }
  return record(value, label)
}

export function readPacket(input: string): Packet {
  return parsePacket(parseDocument(input, '收件材料'))
}

function parsePacket(raw: Record<string, unknown>): Packet {
  if (!Array.isArray(raw.sections) || !raw.sections.length || raw.sections.length > 100) {
    throw new Error('材料需要包含 1 至 100 段内容')
  }
  const known = new Set<string>()
  const sections = raw.sections.map((value: unknown, index: number): Section => {
    const item = record(value, `第 ${index + 1} 段`)
    const id = editionId(item.id, '段落编号')
    if (known.has(id)) throw new Error(`段落编号重复：${id}`)
    known.add(id)
    const format = formats.find(candidate => candidate === item.format)
    const scope = scopes.find(candidate => candidate === item.scope)
    if (!format || !scope) throw new Error(`段落 ${id} 的格式或阅览范围无效`)
    return { id, format, scope, text: text(item.text, '段落正文', 2000) }
  })
  return {
    documentId: editionId(raw.documentId, '合同编号'),
    revision: editionId(raw.revision, '材料版本'),
    counterparty: text(raw.counterparty, '交付对象', 120),
    sections,
  }
}

export function packetKey(packet: Packet): string {
  return `${packet.documentId}/${packet.revision}`
}

export function counterpartySections(packet: Packet): Section[] {
  return packet.sections.filter(section => section.scope === '对方可阅')
}

function normalizeDelivery(delivery: Delivery): Delivery {
  delivery.supplements ??= []
  delivery.archive ??= null
  return delivery
}

export function loadDocket(storage: Storage): Docket {
  const saved = storage.getItem(storageKey)
  if (!saved) return { reviews: [], deliveries: [], replies: [], dispatches: [], drafts: [], handovers: [] }
  const docket = JSON.parse(saved) as Docket
  return {
    reviews: docket.reviews ?? [],
    replies: docket.replies ?? [],
    dispatches: docket.dispatches ?? [],
    drafts: docket.drafts ?? [],
    handovers: docket.handovers ?? [],
    deliveries: (docket.deliveries ?? []).map(normalizeDelivery),
  }
}

export function updateDocket(storage: Storage, change: (current: Docket) => void): Docket {
  const current = loadDocket(storage)
  change(current)
  storage.setItem(storageKey, JSON.stringify(current))
  return current
}

export function register(docket: Docket, packet: Packet) {
  if (docket.reviews.some(review => packetKey(review.packet) === packetKey(packet))) {
    throw new Error('同一合同和版本已经登记，请打开原审阅记录')
  }
  docket.reviews.push({ packet, state: '待审阅', reason: '' })
}

export function issue(docket: Docket, key: string, date: string) {
  const review = pendingReview(docket, key)
  const { documentId, revision, counterparty } = review.packet
  const sections = counterpartySections(review.packet)
  if (!sections.length) throw new Error('材料没有可交付正文，无法签发')
  const copy = { reference: key, documentId, revision, counterparty, sections, issuedAt: date }
  docket.deliveries.push({ copy, acknowledgedAt: null, archivedAt: null, supplements: [], archive: null })
  review.state = '已签发'
}

export function returnForChange(docket: Docket, key: string, reason: string) {
  const review = pendingReview(docket, key)
  review.reason = text(reason, '退回原因', 1000)
  review.state = '已退回'
}

function pendingReview(docket: Docket, key: string): Review {
  const review = docket.reviews.find(item => packetKey(item.packet) === key)
  if (!review || review.state !== '待审阅') throw new Error('这份材料已办结，请重新打开记录核对')
  return review
}

export function findDelivery(docket: Docket, reference: string): Delivery {
  const delivery = docket.deliveries.find(item => item.copy.reference === reference)
  if (!delivery) throw new Error('请先选中要办理的签发件')
  return normalizeDelivery(delivery)
}

/** 台账上显示的当前凭据；只有正式登记的回执与档案凭据会出现在这里，补充签收与撤回不改变它。 */
export function deliveryState(delivery: Delivery): DeliveryState {
  return {
    acknowledgedAt: delivery.acknowledgedAt,
    archivedAt: delivery.archivedAt,
    receiptAcknowledgedAt: delivery.receipt?.acknowledgedAt ?? null,
    supplementCount: delivery.supplements?.length ?? 0,
  }
}

/**
 * 核验一次回执检查是否仍能照原样完成。
 * 返回 null 表示可以继续；否则给出冲突原因，说明台账期间发生了什么。
 */
export function checkConflict(delivery: Delivery, draft: ReceiptCheckDraft): string | null {
  const state = deliveryState(delivery)
  if (delivery.copyDigest && delivery.copyDigest !== draft.copyDigest) {
    return '实际交付件的正文已经变化，这次检查对应的不是同一份交付件。'
  }
  // 只有本次检查自己依据的补充件被撤回时才阻断；其他补充签收的撤回不影响首次回执。
  const supplement = draft.supplementId
    ? delivery.supplements.find(item => item.id === draft.supplementId)
    : undefined
  if (supplement?.state === '已撤回') {
    return '这次检查依据的补充签收已撤回，首次回执仍以正式原件为准，不能按原样办结。'
  }
  if (state.archivedAt) return '这次回执检查期间，该签发件已由另一笔签收办结归档；请回到台账核对，不要重复出具凭据。'
  if (state.acknowledgedAt && state.acknowledgedAt !== draft.base.acknowledgedAt) {
    return '这次回执检查期间，另一笔签收已登记正式收件回执；当前操作不能照原样完成，请先核对台账。'
  }
  if (state.receiptAcknowledgedAt && state.receiptAcknowledgedAt !== draft.base.receiptAcknowledgedAt) {
    return '这次回执检查期间，已核入另一份收件回执；当前检查不能再按原样登记。'
  }
  return null
}

/** 核对结果暂存为草稿：不改变台账，关掉或换标签后仍可续办。 */
export function saveCheckDraft(docket: Docket, draft: Omit<ReceiptCheckDraft, 'id' | 'state' | 'archiveId'>): ReceiptCheckDraft {
  if (!draft.reference || !draft.copyDigest) throw new Error('回执检查缺少实际交付件，无法暂存')
  const existing = docket.drafts.find(item => item.reference === draft.reference && item.state === '核对中')
  if (existing) {
    existing.receipt = draft.receipt
    existing.copyDigest = draft.copyDigest
    existing.checkedAt = draft.checkedAt
    existing.checkedBy = draft.checkedBy
    existing.note = draft.note
    existing.base = draft.base
    return existing
  }
  const saved: ReceiptCheckDraft = { ...draft, id: newId('draft'), state: '核对中', archiveId: null }
  docket.drafts.push(saved)
  return saved
}

export function dropCheckDraft(docket: Docket, id: string) {
  const draft = docket.drafts.find(item => item.id === id)
  if (draft && draft.state === '核对中') draft.state = '已失效'
}

/**
 * 用暂存的回执检查正式办结首次存档。
 * 办理前重新读一次台账；如别处已有别的签收或归档，则拒绝并说明冲突。
 */
export function completeCheckDraft(docket: Docket, id: string, actor: string, date: string): ArchiveCredential {
  const draft = docket.drafts.find(item => item.id === id)
  if (!draft) throw new Error('没有找到这次回执检查')
  if (draft.state === '已办') throw new Error('这次回执检查已经办结，请勿重复出具凭据')
  if (draft.state === '已失效') throw new Error('这次回执检查已经失效，请重新核对回执文件')
  const delivery = findDelivery(docket, draft.reference)
  const conflict = checkConflict(delivery, draft)
  if (conflict) throw new Error(conflict)
  if (delivery.receipt && delivery.receipt.acknowledgedAt !== draft.receipt.acknowledgedAt) {
    throw new Error('该签发件已登记另一份收件回执，不能再用这次检查出具凭据')
  }
  const supplement = draft.supplementId
    ? delivery.supplements.find(item => item.id === draft.supplementId)
    : undefined
  if (supplement && supplement.state === '已撤回') {
    throw new Error('这次检查依据的补充签收已撤回，不能按原样办结；请重新核对真正的首次回执。')
  }
  delivery.receipt = { ...draft.receipt }
  delivery.acknowledgedAt = draft.receipt.acknowledgedAt
  delivery.copyDigest = draft.copyDigest
  if (supplement && supplement.state === '待复核') supplement.state = '已确认'
  const credential = archiveDelivery(docket, delivery, actor, date)
  draft.state = '已办'
  draft.archiveId = credential.id
  return credential
}

function archiveDelivery(docket: Docket, delivery: Delivery, actor: string, date: string): ArchiveCredential {
  if (!delivery.receipt) throw new Error('请先核对收件回执文件，再归档')
  if (delivery.archive) throw new Error('该签发件已经归档，不能重复出具存档凭据')
  delivery.archivedAt = date
  const credential: ArchiveCredential = {
    id: newId('archive'),
    reference: delivery.copy.reference,
    copyDigest: delivery.copyDigest ?? '',
    archivedAt: date,
    archivedBy: actor,
    receiptAcknowledgedAt: delivery.receipt.acknowledgedAt,
    receiptCopyDigest: delivery.receipt.copyDigest,
  }
  delivery.archive = credential
  return credential
}

/**
 * 为下一班生成一份能实际续办的现场核验凭据。
 * 凭据只记录本次现场核对到的回执，不代替正式回执，也不改变台账。
 */
export function prepareHandover(docket: Docket, draftId: string, actor: string, date: string, note: string): HandoverCredential {
  const draft = docket.drafts.find(item => item.id === draftId)
  if (!draft) throw new Error('没有找到这次回执检查')
  if (draft.state !== '核对中') throw new Error('这次回执检查已经办结或失效，不能生成续办凭据')
  const delivery = findDelivery(docket, draft.reference)
  const conflict = checkConflict(delivery, draft)
  if (conflict) throw new Error(conflict)
  const credential: HandoverCredential = {
    id: newId('handover'),
    reference: draft.reference,
    copyDigest: draft.copyDigest,
    receiptCopyDigest: draft.receipt.copyDigest,
    receiptAcknowledgedAt: draft.receipt.acknowledgedAt,
    checkedAt: date,
    checkedBy: actor,
    note: `${draft.note}${draft.note ? '；' : ''}${text(note, '续办说明', 500)}`,
    state: '待续办',
    actualReceiptAcknowledgedAt: null,
    archivedAt: null,
    archivedBy: null,
  }
  docket.handovers.push(credential)
  return credential
}

export type HandoverClaim = { checkedAt: string; checkedBy: string; note: string }

/**
 * 从原交班核验入口凭原件重新签出首次存档。
 * 需要重新出示真正的首次回执；凭据只给一份首档，用过即失效。
 */
export function resumeHandover(
  docket: Docket,
  handoverId: string,
  receiptInput: string,
  claim: HandoverClaim,
  actor: string,
  date: string,
): ArchiveCredential {
  const handover = docket.handovers.find(item => item.id === handoverId)
  if (!handover) throw new Error('没有找到这份交班核验凭据')
  if (handover.state === '已使用') throw new Error('这份续办凭据已经用掉，首次存档已经办结；请回到台账核对，不要重复出具凭据')
  if (handover.state === '已失效') throw new Error('这份续办凭据已经失效，请重新核验真正的首次回执')
  const delivery = findDelivery(docket, handover.reference)
  if (delivery.archive || delivery.archivedAt) throw new Error('该签发件已经归档，这份续办凭据不能再出具首档')
  if (delivery.copyDigest && delivery.copyDigest !== handover.copyDigest) {
    throw new Error('该签发件已按另一份交付件办结，这份续办凭据对应不上实际交付件')
  }
  let raw: Receipt
  try {
    raw = JSON.parse(receiptInput) as Receipt
  } catch {
    throw new Error('收件回执需要使用 JSON 格式')
  }
  if (raw.reference !== handover.reference) throw new Error('这份回执对应的不是待续办的签发件')
  if (raw.copyDigest !== handover.receiptCopyDigest) {
    throw new Error('这份回执不是本次现场核验的首次回执；补充件的回执不能替换首次回执')
  }
  const acknowledgedAt = timestamp(raw.acknowledgedAt)
  if (acknowledgedAt !== handover.receiptAcknowledgedAt) {
    throw new Error('这份回执不是现场核验的首次回执；补充件的回执不能替换首次回执')
  }
  if (delivery.acknowledgedAt && delivery.acknowledgedAt !== acknowledgedAt) {
    throw new Error('该签发件已登记另一笔正式签收，不能按这份续办凭据出档')
  }
  if (claim && typeof claim.checkedBy === 'string') {
    handover.note = `${handover.note}${handover.note ? '；' : ''}${text(claim.checkedBy, '续办人', 80)}于${timestamp(claim.checkedAt)}续办`
  }
  delivery.receipt = { reference: handover.reference, copyDigest: handover.receiptCopyDigest, acknowledgedAt }
  delivery.acknowledgedAt = acknowledgedAt
  delivery.copyDigest = handover.copyDigest
  const credential = archiveDelivery(docket, delivery, actor, date)
  handover.state = '已使用'
  handover.actualReceiptAcknowledgedAt = acknowledgedAt
  handover.archivedAt = credential.archivedAt
  handover.archivedBy = credential.archivedBy
  return credential
}

export function checkHandoverReceipt(handover: HandoverCredential, receiptInput: string): boolean {
  try {
    const raw = JSON.parse(receiptInput) as Receipt
    return raw.reference === handover.reference && raw.copyDigest === handover.receiptCopyDigest &&
      raw.acknowledgedAt === handover.receiptAcknowledgedAt
  } catch {
    return false
  }
}

export function acknowledge(docket: Docket, reference: string, date: string) {
  const delivery = findDelivery(docket, reference)
  if (delivery.archivedAt) throw new Error('该签发件已经归档，不能再登记收件回执')
  if (!delivery.acknowledgedAt) delivery.acknowledgedAt = date
}

export function archiveCopy(docket: Docket, reference: string, date: string, actor = '') {
  const delivery = findDelivery(docket, reference)
  if (!delivery.acknowledgedAt) throw new Error('请先登记收件回执')
  archiveDelivery(docket, delivery, actor, date)
}

/**
 * 登记一份补充签收（例如补充件回执）。只作为待复核记录，不改变首次正式回执。
 */
export function recordSupplement(
  docket: Docket,
  reference: string,
  receipt: Receipt,
  actor: string,
  date: string,
): Supplement {
  const delivery = findDelivery(docket, reference)
  if (receipt.reference !== reference) throw new Error('补充签收回执与签发件不匹配')
  const duplicate = delivery.supplements.some(item => item.receipt.acknowledgedAt === receipt.acknowledgedAt &&
    item.receipt.copyDigest === receipt.copyDigest && item.state !== '已撤回')
  if (duplicate) throw new Error('这份补充签收已经登记')
  const supplement: Supplement = {
    id: newId('supplement'),
    receipt: { ...receipt },
    state: '待复核',
    recordedAt: date,
    recordedBy: actor,
    withdrawal: null,
  }
  delivery.supplements.push(supplement)
  return supplement
}

export function findSupplement(delivery: Delivery, supplementId: string): Supplement {
  const supplement = delivery.supplements.find(item => item.id === supplementId)
  if (!supplement) throw new Error('没有找到这份补充签收')
  return supplement
}

/**
 * 撤回一份补充签收。撤回理由只留在经办记录里；首次正式回执与首档不受影响。
 */
export function withdrawSupplement(docket: Docket, supplementId: string, reason: string, actor: string, date: string) {
  for (const delivery of docket.deliveries) {
    const supplement = delivery.supplements.find(item => item.id === supplementId)
    if (!supplement) continue
    if (supplement.state === '已撤回') throw new Error('这份补充签收已经撤回')
    if (supplement.state === '已确认') throw new Error('这份补充签收已复核确认，不能撤回，请另办更正')
    supplement.withdrawal = { reason: text(reason, '撤回理由', 500), withdrawnAt: date, withdrawnBy: actor }
    supplement.state = '已撤回'
    return supplement
  }
  throw new Error('没有找到这份补充签收')
}

export function findHandover(docket: Docket, id: string): HandoverCredential | undefined {
  return docket.handovers.find(item => item.id === id)
}

function newId(prefix: string): string {
  const source = globalThis.crypto
  if (source && typeof source.randomUUID === 'function') return `${prefix}-${source.randomUUID()}`
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function timestamp(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    throw new Error('签发或收件时间无效')
  }
  const date = new Date(value)
  if (!Number.isFinite(date.valueOf()) || date.toISOString() !== value) throw new Error('签发或收件时间无效')
  return value
}

export function readCopy(input: string): Copy {
  const raw = parseDocument(input, '交付件')
  const { documentId, revision, counterparty, sections } = parsePacket(raw)
  const reference = `${documentId}/${revision}`
  if (raw.reference !== reference || sections.some(section => section.scope !== '对方可阅')) {
    throw new Error('该文件无法作为交付件查阅')
  }
  return { reference, documentId, revision, counterparty, sections, issuedAt: timestamp(raw.issuedAt) }
}

export async function makeReceipt(copy: Copy): Promise<Receipt> {
  return { reference: copy.reference, copyDigest: await copyDigest(copy), acknowledgedAt: new Date().toISOString() }
}

export async function verifyReceipt(input: string, copy: Copy): Promise<Receipt> {
  const raw = parseDocument(input, '收件回执', maxReceiptSize)
  const digest = await copyDigest(copy)
  if (raw.reference !== copy.reference || raw.copyDigest !== digest) throw new Error('该回执与选中的签发件不匹配')
  const acknowledgedAt = timestamp(raw.acknowledgedAt)
  if (acknowledgedAt < copy.issuedAt) throw new Error('收件时间早于签发时间')
  return { reference: copy.reference, copyDigest: digest, acknowledgedAt }
}

/** 供界面把当前交付件钉在草稿上的摘要。 */
export async function digestOf(copy: Copy): Promise<string> {
  return copyDigest(copy)
}

async function copyDigest(copy: Copy): Promise<string> {
  const stable = readCopy(JSON.stringify(copy))
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(stable)))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function recordReceipt(docket: Docket, receipt: Receipt) {
  const delivery = findDelivery(docket, receipt.reference)
  if (delivery.archivedAt) throw new Error('该签发件已经归档')
  if (delivery.receipt) {
    if (delivery.receipt.acknowledgedAt !== receipt.acknowledgedAt) throw new Error('该签发件已有收件回执')
    return
  }
  delivery.receipt = receipt
  delivery.acknowledgedAt = receipt.acknowledgedAt
}

function replyFields(copy: Copy, sectionId: unknown, replacement: unknown) {
  const id = editionId(sectionId, '回传段落')
  if (!copy.sections.some(section => section.id === id)) throw new Error('签发件里没有这个段落')
  return { sectionId: id, replacement: text(replacement, '拟改正文', 2000) }
}

export async function makeReturnedEdit(copy: Copy, sectionId: string, replacement: string): Promise<ReturnedEdit> {
  const fields = replyFields(copy, sectionId, replacement)
  return { reference: copy.reference, copyDigest: await copyDigest(copy), ...fields }
}

export async function verifyReturnedEdit(input: string, copy: Copy): Promise<ReturnedEdit> {
  const raw = parseDocument(input, '修订回传')
  const digest = await copyDigest(copy)
  if (raw.reference !== copy.reference || raw.copyDigest !== digest) throw new Error('修订回传与选中的签发件不匹配')
  return { reference: copy.reference, copyDigest: digest, ...replyFields(copy, raw.sectionId, raw.replacement) }
}

export function saveReturnedEdit(docket: Docket, edit: ReturnedEdit) {
  findDelivery(docket, edit.reference)
  const same = docket.replies.some(({ edit: known }) =>
    known.reference === edit.reference && known.sectionId === edit.sectionId && known.replacement === edit.replacement,
  )
  if (!same) docket.replies.push({ edit, nextReference: null })
}

export function createRevisedPacket(docket: Docket, edit: ReturnedEdit, version: string): string {
  const candidate = docket.replies.find(item => item.edit.reference === edit.reference &&
    item.edit.sectionId === edit.sectionId && item.edit.replacement === edit.replacement)
  if (!candidate) throw new Error('请先登记修订回传')
  if (candidate.nextReference) return candidate.nextReference
  const original = docket.reviews.find(item => packetKey(item.packet) === edit.reference)
  if (!original || original.state !== '已签发') throw new Error('签发原件无法找到')
  const packet: Packet = {
    ...original.packet,
    revision: editionId(version, '后续材料版本'),
    sections: original.packet.sections.map(section => section.id === edit.sectionId && section.scope === '对方可阅'
      ? { ...section, text: edit.replacement }
      : section),
  }
  register(docket, packet)
  const key = packetKey(packet)
  candidate.nextReference = key
  return key
}

export function registerDispatch(docket: Docket, id: string, references: string[], date: string) {
  id = editionId(id, '交接批号')
  if (!references.length || references.length > 20) throw new Error('请选择 1 至 20 份签发件')
  if (docket.dispatches.some(item => item.id === id)) throw new Error('交接批号已经存在，请打开原批次')
  const copies = [...new Set(references)].map(reference => findDelivery(docket, reference).copy)
  const recipient = copies[0].counterparty
  if (copies.some(copy => copy.counterparty !== recipient)) throw new Error('请将不同交付对象分开交接')
  const encoded = JSON.stringify({ batch: id, recipient, copies }, null, 2)
  readDispatchFile(encoded)
  docket.dispatches.push({ id, recipient, references: copies.map(copy => copy.reference), createdAt: date })
}

export function downloadDispatch(docket: Docket, id: string) {
  const dispatch = docket.dispatches.find(item => item.id === id)
  if (!dispatch) throw new Error('交接批次不存在')
  const copies = dispatch.references.map(reference => findDelivery(docket, reference).copy)
  downloadJson({ batch: dispatch.id, recipient: dispatch.recipient, copies }, `${dispatch.id}-dispatch.json`)
}

type DispatchFile = { batch: string; recipient: string; copies: Copy[] }

export function readDispatchFile(input: string): DispatchFile {
  const raw = parseDocument(input, '合同交接包', 2 * 1024 * 1024)
  const batch = editionId(raw.batch, '交接批号')
  const recipient = text(raw.recipient, '交付对象', 120)
  if (!Array.isArray(raw.copies) || !raw.copies.length || raw.copies.length > 20) throw new Error('交接包需要包含 1 至 20 份签发件')
  const copies = raw.copies.map(value => readCopy(JSON.stringify(value)))
  if (new Set(copies.map(copy => copy.reference)).size !== copies.length || copies.some(copy => copy.counterparty !== recipient)) {
    throw new Error('交接包内的签发件重复或交付对象不一致')
  }
  return { batch, recipient, copies }
}

export function downloadJson(value: Copy | Receipt | ReturnedEdit | DispatchFile | HandoverCredential, filename: string) {
  const body = JSON.stringify(value, null, 2)
  const url = URL.createObjectURL(new Blob([body], { type: 'application/json' }))
  const anchor = document.createElement('a')
  anchor.download = filename
  anchor.href = url
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function downloadCopy(copy: Copy) {
  downloadJson(copy, `${copy.documentId}-${copy.revision}.json`)
}

