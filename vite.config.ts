import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

// 地図・海図のタイル。見た範囲と、出港前に保存した範囲（src/tiles.ts の TILE_CACHE）を、電波がない時に表示する
// 今の水面の形（.pmtiles）は、大きなファイルの一部ずつを取得するので、ここでは扱わない（src/waterMask.ts が保存する）
const GSI_TILES = /^https:\/\/cyberjapandata\.gsi\.go\.jp\/(?!.*\.pmtiles)/
const TILE_HOSTS = /^https:\/\/(tile\.openstreetmap\.org|tiles\.openseamap\.org|wms\.gebco\.net)\//

// 版番号はビルドした日時（日本時間）。版番号・クレジットの表示と、新しい版への切り替えは public/appver.js
const appVersion = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 16).replace(/-/g, '.').replace('T', '.').replace(':', '')
const appver = {
  name: 'appver',
  transformIndexHtml: () => [
    { tag: 'script', attrs: { src: './appver.js', 'data-version': appVersion, defer: true }, injectTo: 'head' as const },
  ],
}

// https://vite.dev/config/
export default defineConfig({
  base: './',
  plugins: [
    appver,
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon-32.png', 'apple-touch-icon.png'],
      manifest: {
        name: '海ログ OceanLog',
        short_name: '海ログ',
        description: 'ボート・水上バイクの航行支援アプリ。現在地・航跡・潮汐・日の出日没・風・気圧・波',
        lang: 'ja',
        id: './',
        display: 'standalone',
        orientation: 'portrait',
        categories: ['navigation', 'weather', 'sports'],
        start_url: './',
        scope: './',
        background_color: '#0b3d5c',
        theme_color: '#0b3d5c',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        // help.html・privacy.html はアプリ（SPA）ではない単独のページ。指定しないと、オフライン対応の仕組みがアプリの画面を返してしまう
        // /.well-known/（Android アプリとの結び付けの assetlinks.json）も、アプリの画面に差し替えない
        navigateFallbackDenylist: [/\/(help|privacy)\.html(\?.*)?$/, /\/\.well-known\//],
        runtimeCaching: [
          {
            // 地理院タイルは CORS で取得する。<img> のまま（中身の見えない応答）で保存すると、ブラウザは1枚を平均 7MB と数えるので、
            // 数千枚で端末の保存の上限（写真・航跡の記録と共通）に達し、それ以上保存できなくなる（CORS なら実際の大きさ、15KB ほど）
            urlPattern: GSI_TILES,
            handler: 'CacheFirst',
            options: {
              cacheName: 'map-tiles',
              fetchOptions: { mode: 'cors', credentials: 'omit' },
              expiration: { maxEntries: 20000, maxAgeSeconds: 90 * 24 * 60 * 60 },
              // 404 は、沖などタイルのない所。何度も取りに行かないよう、これも覚える
              cacheableResponse: { statuses: [0, 200, 404] },
              // CORS で取れない時は、これまでどおり <img> の要求のまま取得して表示する（保存はしない）
              plugins: [{ handlerDidError: async ({ request }) => fetch(request) }],
            },
          },
          {
            urlPattern: TILE_HOSTS,
            handler: 'CacheFirst',
            options: {
              cacheName: 'map-tiles',
              expiration: { maxEntries: 20000, maxAgeSeconds: 90 * 24 * 60 * 60 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // OCR の部品（tesseract.js の worker・wasm・言語データ）は CDN から読み込む。一度読み込んだら端末に保存する（LeadLog と同じ）
            urlPattern: /^https:\/\/cdn\.jsdelivr\.net\/npm\/(?:tesseract\.js|tesseract\.js-core|@tesseract\.js-data)/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'ocr-assets',
              expiration: { maxEntries: 40, maxAgeSeconds: 365 * 24 * 60 * 60 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // 気象庁の地域の表（めったに変わらない）
            urlPattern: /^https:\/\/www\.jma\.go\.jp\/bosai\/common\/const\/area\.json$/,
            handler: 'StaleWhileRevalidate',
            options: { cacheName: 'jma-area', cacheableResponse: { statuses: [0, 200] } },
          },
        ],
      },
    }),
  ],
})
