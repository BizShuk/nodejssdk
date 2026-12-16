# AGENTS.md — nodejssdk 技術脈絡

業務定義見 [README.md](README.md).

## 結構

```tree
src/config/
├── index.js     # 對外 export (subpath @bizshuk/nodejssdk/config)
├── config.js    # 分層載入, get/set, 目錄, sources, profile
├── cli.js       # config 子命令 (subpath @bizshuk/nodejssdk/config/cli), 服務明確呼叫才執行
├── formats.js   # dotenv / JSON / YAML 的 parse 與 write
├── vault.js     # .env.vault (ENV-VAULT-2) 解密: 密碼與 device token
└── watcher.js   # mtime polling 重新載入 + callback
src/obs/
├── index.js     # 對外 export (subpath @bizshuk/nodejssdk/obs)
├── obs.js       # start / shutdown 生命週期
├── settings.js  # 環境變數解析與預設 endpoint
├── metrics.js   # SRE metric (心跳, HTTP, task) 與 business meter
├── tracing.js   # TracerProvider, span(), AsyncLocalStorage context
└── log.js       # stdout JSON + Loki 批次推送, console 接管與還原
test/fixtures/   # 由 gosdk 產生的 vault 與 token, 驗證跨語言相容
```

## 關鍵決策

- `行為對齊 gosdk/config`: gosdk 是規格的 owner, 本 repo 跟隨.
- `純 ESM JavaScript, 無 build step`: 只依賴 `yaml` 與 OpenTelemetry, 加解密用 `node:crypto`.
- `入口叫 init 而非 default`: `default` 在 ESM 是保留的 export 名稱.
- `vault 只讀`, `watcher 用 polling`: 同 pythonsdk.
- `obs 用 plain function call`: 不提供 decorator / wrapper 注入, 也不用 OTel auto-instrumentation (送出的 semconv 名稱與 inf-grafana `metric-naming.md` 不符).
- `obs 端點預設指向 liva 的 .local domain`: 設成空字串關閉單一訊號, `OTEL_SDK_DISABLED=true` 全關.
- `OTLP 一律 protobuf`: VictoriaMetrics 的 `/opentelemetry/v1/metrics` 拒收 JSON (回 400).
- `不設 global MeterProvider / TracerProvider`: `meter()` / `tracer()` 由本模組提供; 只有 context manager 是 global (span 跨 await 需要).
- `logs 走 Loki push API 而非 OTLP`: Loki 的 OTLP 會把 `service.name` 轉成 `service_name`, 不符 stream label `service` 的契約.
- `start() 接管 console`: 既有 `console.*` 不改碼就進 Loki; `obs.log.<level>` 照常可用, 兩者輸出同格式. 自身輸出走 `process.stdout.write`, 不經 console, 避免遞迴.
