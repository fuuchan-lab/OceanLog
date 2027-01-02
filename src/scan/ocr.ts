/**
 * 文字の読み取り（OCR）。LeadLog と同じく tesseract.js（端末の中で動く OCR）で、日本語と英語を読む。
 * 初回だけ、読み取り用のデータ（数十MB）をダウンロードする。以降はブラウザに保存されたものを使う。
 */
import type { Worker } from 'tesseract.js'

export interface OcrLine {
  text: string
  height: number
}

export interface OcrProgress {
  /** 'loading' はデータの準備中、'recognizing' は読み取り中 */
  phase: 'loading' | 'recognizing'
  /** 0〜1 */
  progress: number
}

type Listener = (p: OcrProgress) => void

let workerPromise: Promise<Worker> | null = null
let listener: Listener | null = null

/** 使い終わってこの時間たったら、読み取りの部品（100MB 以上のメモリーを使う）を片付ける。次に使う時は、端末に保存した分から作り直す */
const IDLE_MS = 60_000
let idleTimer: ReturnType<typeof setTimeout> | undefined
let running = 0

function releaseWhenIdle() {
  clearTimeout(idleTimer)
  idleTimer = setTimeout(() => {
    if (running > 0 || !workerPromise) return
    const old = workerPromise
    workerPromise = null
    void old.then((w) => w.terminate()).catch(() => {})
  }, IDLE_MS)
}

function getWorker(): Promise<Worker> {
  workerPromise ??= (async () => {
    // 大きいライブラリなので、使う時だけ読み込む
    const { createWorker, PSM } = await import('tesseract.js')
    const worker = await createWorker(['jpn', 'eng'], 1, {
      logger: (m) => {
        const phase = m.status === 'recognizing text' ? 'recognizing' : 'loading'
        listener?.({ phase, progress: typeof m.progress === 'number' ? m.progress : 0 })
      },
    })
    // 表の形の書類（免許証・検査手帳）は、自動のページ分割（PSM 3）で読む
    await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO })
    return worker
  })().catch((e: unknown) => {
    workerPromise = null // 通信の失敗などの後に、もう一度試せるようにする
    throw e
  })
  return workerPromise
}

export interface OcrResult {
  text: string
  lines: OcrLine[]
}

export async function recognize(image: HTMLCanvasElement, onProgress?: Listener): Promise<OcrResult> {
  listener = onProgress ?? null
  running++
  try {
    const worker = await getWorker()
    const { data } = await worker.recognize(image, {}, { text: true, blocks: true })
    const lines: OcrLine[] = []
    for (const block of data.blocks ?? []) {
      for (const para of block.paragraphs) {
        for (const line of para.lines) {
          const text = line.text.replace(/\n/g, ' ').trim()
          if (text) lines.push({ text, height: line.rowAttributes?.rowHeight || line.bbox.y1 - line.bbox.y0 })
        }
      }
    }
    return { text: data.text.trim(), lines }
  } finally {
    listener = null
    running--
    releaseWhenIdle()
  }
}
