<template>
  <section class="page">
    <div class="page-head"><h2>交付件查验</h2></div>
    <label>选择合同交付件 <input type="file" accept="application/json,.json" @change="openCopy" /></label>
    <label class="reader-field">选择合同交接包 <input type="file" accept="application/json,.json" @change="openDispatch" /></label>
    <label v-if="bundle.length" class="reader-field">交接包内的签发件
      <select v-model="reference" @change="selectDispatchCopy">
        <option value="">请选择签发件</option>
        <option v-for="item in bundle" :key="item.reference" :value="item.reference">{{ item.reference }}</option>
      </select>
    </label>
    <button class="btn" type="button" @click="refreshLedger">刷新经办台账凭据</button>
    <p v-if="message" role="status">{{ message }}</p>
    <p v-if="ledger" class="reader-ledger" :class="{ matched: ledger.matched }" role="status">
      {{ ledger.text }}
    </p>
    <article v-if="copy" aria-label="收到的交付件">
      <h3>{{ copy.reference }}</h3>
      <p>交付对象 {{ copy.counterparty }}</p>
      <ContractSections :sections="copy.sections" />
      <button class="btn primary" type="button" :disabled="busy" @click="confirm">下载收件回执</button>
      <form class="reply-form" @submit.prevent="returnEdit">
        <h4>回传修订</h4>
        <label>拟修改段落
          <select v-model="sectionId" required>
            <option value="">请选择段落</option>
            <option v-for="section in copy.sections" :key="section.id" :value="section.id">{{ section.id }}</option>
          </select>
        </label>
        <label>拟改正文 <textarea v-model="replacement" rows="3" required maxlength="2000" /></label>
        <button class="btn" type="submit" :disabled="busy">下载修订回传</button>
      </form>
    </article>
  </section>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import ContractSections from '@/components/ContractSections.vue'
import {
  digestOf, downloadJson, findDelivery, loadDocket, makeReceipt, makeReturnedEdit, readCopy, readDispatchFile,
} from '@/domain/material-circulation'
import type { Copy } from '@/domain/material-circulation'

const copy = ref<Copy | null>(null)
const message = ref('')
const bundle = ref<Copy[]>([])
const reference = ref('')
const busy = ref(false)
const sectionId = ref('')
const replacement = ref('')
const ledger = ref<{ matched: boolean; text: string } | null>(null)
let selection = 0

function display(value: string | null | undefined): string {
  if (!value) return '未登记'
  const date = new Date(value)
  return Number.isFinite(date.valueOf()) ? date.toISOString().replace('T', ' ').slice(0, 19) + 'Z' : value
}

function short(value: string | null | undefined): string {
  if (!value) return '—'
  return value.length > 16 ? `${value.slice(0, 16)}…` : value
}

/** 台账显示的最新收件与存档凭据；两个标签刷新后读到的是同一份实件记录。 */
async function refreshLedger() {
  const selected = copy.value
  if (!selected) {
    ledger.value = null
    return
  }
  try {
    const delivery = findDelivery(loadDocket(localStorage), selected.reference)
    const digest = await digestOf(selected)
    if (copy.value !== selected) return
    const matched = !delivery.copyDigest || delivery.copyDigest === digest
    ledger.value = {
      matched,
      text: matched
        ? `${delivery.copy.reference} 交付件 ${short(digest)} · 收件回执 ${short(delivery.receipt?.copyDigest)} · 收件 ${display(delivery.acknowledgedAt)} · 存档 ${display(delivery.archivedAt)}`
        : `${delivery.copy.reference} 台账对应的不是这份交付副本，请用同一份签发件重新查询。`,
    }
  } catch (error) {
    ledger.value = { matched: false, text: error instanceof Error ? error.message : '经办台账无法读取' }
  }
}

watch(copy, () => { void refreshLedger() })

function resetCopy() {
  copy.value = null
  sectionId.value = ''
  replacement.value = ''
  message.value = ''
}

function selectDispatchCopy() {
  selection++
  resetCopy()
  ledger.value = null
  copy.value = bundle.value.find(item => item.reference === reference.value) ?? null
}

async function openDispatch(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  if (!file) return
  const request = ++selection
  resetCopy()
  bundle.value = []
  reference.value = ''
  target.value = ''
  try {
    if (file.size > 2 * 1024 * 1024) throw new Error('交接包超过 2 MiB')
    const received = readDispatchFile(await file.text())
    if (request === selection) {
      bundle.value = received.copies
      message.value = `交接批次 ${received.batch}：${received.copies.length} 份签发件。`
    }
  } catch (error) {
    if (request === selection) message.value = error instanceof Error ? error.message : '交接包无法打开'
  }
}

async function openCopy(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  if (!file) return
  const request = ++selection
  resetCopy()
  ledger.value = null
  bundle.value = []
  reference.value = ''
  target.value = ''
  try {
    if (file.size > 256 * 1024) throw new Error('交付件文件超过 256 KiB')
    const received = readCopy(await file.text())
    if (request === selection) copy.value = received
  } catch (error) {
    if (request === selection) message.value = error instanceof Error ? error.message : '交付件无法读取'
  }
}

async function confirm() {
  const selected = copy.value
  if (!selected || busy.value) return
  const request = selection
  busy.value = true
  try {
    const receipt = await makeReceipt(selected)
    if (request === selection) {
      downloadJson(receipt, `${selected.documentId}-${selected.revision}-receipt.json`)
      message.value = '收件回执已生成。'
    }
  } catch (error) {
    if (request === selection) message.value = error instanceof Error ? error.message : '收件回执无法生成'
  } finally {
    busy.value = false
  }
}
async function returnEdit() {
  const selected = copy.value
  if (!selected || busy.value) return
  const request = selection
  busy.value = true
  try {
    const edit = await makeReturnedEdit(selected, sectionId.value, replacement.value)
    if (request === selection) {
      downloadJson(edit, `${selected.documentId}-${selected.revision}-edit.json`)
      message.value = '修订回传已生成。'
    }
  } catch (error) {
    if (request === selection) message.value = error instanceof Error ? error.message : '修订回传无法生成'
  } finally {
    busy.value = false
  }
}
</script>

<style scoped>
.reader-field { display: block; margin-block: .65rem; }
.reply-form { margin-block: 1rem; }
.reply-form label { display: grid; gap: .35rem; max-width: 40rem; margin-block: .65rem; }
.reply-form textarea, .reply-form select { font: inherit; padding: .4rem; }
</style>
