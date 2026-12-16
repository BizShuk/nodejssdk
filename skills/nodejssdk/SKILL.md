---
name: nodejssdk
description: >
    Use when a Node.js service in this workspace reads configuration, app
    directories or metrics / traces / logs through `@bizshuk/nodejssdk` — installing it pinned to a git
    tag, calling `config.init`, reading keys (getString / getInt / getBool),
    layering settings.json / config.yaml / .env / .env.vault, resolving
    ~/.config/<app>/{data,logs,secrets,assets,run,tmp,backup}, hot reload,
    opening a gosdk `.env.vault`, or giving the service a `config`
    subcommand (show / update / default seeding). Triggers on: "nodejssdk",
    "@bizshuk/nodejssdk", "config.init", "node 讀設定", "node config",
    "nodejssdk config 子命令", "runConfig", "registerDefault",
    "getAppDataDir", ".env.vault in node", "升級 nodejssdk",
    "obs.start", "recordHTTP", "obs.log", "node metrics", "node tracing",
    "送 loki", "接 VictoriaMetrics", "觀測性".
---

# nodejssdk

`@bizshuk/nodejssdk/config` 是 gosdk/config 的 Node 版: 同樣的檔名, 優先權, env 命名與 vault 格式, 讓 Node 服務和 Go 服務讀同一組設定檔. ESM only.

## 安裝 (一律鎖 git tag)

通用規則 (工具選擇, 版本來源, 稽核) 見 inf 的 `inf-spec` skill `references/dependency.md`; 這裡只列本套件的寫法.

版本只由 git tag 決定 (`package.json` 的 `version` 固定 `0.0.0`, 不代表版本). 推 master 會自動打下一個 `vX.Y.Z`.

```bash
git ls-remote --tags https://github.com/bizshuk/nodejssdk   # 看有哪些版本
pnpm add github:bizshuk/nodejssdk#v0.0.4                   # 鎖定單一 tag
pnpm add 'github:bizshuk/nodejssdk#semver:^0.0.1'          # 或給範圍
```

不要寫成不帶 `#tag` 的 `github:bizshuk/nodejssdk`: 那等於追 master, lockfile 一更新行為就變.

## 啟動時載入一次

```js
import * as config from '@bizshuk/nodejssdk/config';

await config.init({
  appName: 'myapp',                              // 加入 ~/.config/myapp 為搜尋目錄
  defaultValue: { server: { port: 8080 } },      // JSON 字串或物件, 最低層
  // configDir: '~/somewhere',                   // 強制指定目錄, 蓋過 appName 推導
  // watch: true,                                // 檔案變動自動 reload
});

config.getInt('server.port');
config.getString('db_dsn');
config.isProduction();                           // PROFILE=production|prod
```

讀不到值 (空字串 / undefined) 先查: 有沒有呼叫 `init`, `appName` 是否正確, 檔案是否在搜尋目錄. 用 `config.sources()` 看每個檔名實際載入的路徑.

## 優先權 (低到高)

`defaultValue` < OS env < `config.yaml` < `config.local.yaml` < `settings.json` < `settings.local.json` < `.env` < `.env.vault` < `.env.local.vault` < `.env.local` < `config.set()`

- 設定檔勝過 OS env: 要用 env 覆寫, 檔案裡就不能有同一個 key.
- 搜尋目錄 `.`, `./conf`, `~/.config/<appName>`; 每個檔名取第一個找到的目錄.
- Key 不分大小寫, 巢狀用 `.`; 對應 env 名稱 = `config.envName(key)` (大寫, `.` 換 `_`).
- 新服務一律用扁平大寫 key (`DB_DSN`, `SERVER_ADDR`), 避免巢狀 key 在沒有設定檔時接不到 env.
- `settings.json` 接受 JSONC (`//`, `/* */` 註解, 結尾逗號), 與 gosdk 相同.

## App 目錄

全部掛在 `config.getAppConfigDir()` (`~/.config/<app>` 或 `configDir`) 底下, 與 gosdk 相同配置:

| 函式 | 目錄 | 放什麼 |
| --- | --- | --- |
| `getAppDataDir()` | `data/` | 持久狀態: `default.db`, `*.jsonl`, state json |
| `getAppLogsDir()` | `logs/` | log 檔 |
| `getAppSecretsDir()` | `secrets/` | 不是設定來源的憑證: key, OAuth token, cookie |
| `getAppAssetsDir()` | `assets/` | 圖片等靜態媒體 |
| `getAppRunDir()` | `run/` | lock, socket, pid, 程序結束即無意義 |
| `getAppTmpDir()` | `tmp/` | 暫存, 隨時可能被刪, 用前自行 `mkdir -p` |
| `getAppBackupDir()` | `backup/` | `<file>.<YYYYMMDD-HHMMSS>` 備份, 不留在設定根目錄 |

函式只回傳路徑, 不建立目錄: 寫入前 `fs.mkdirSync(dir, { recursive: true })`. 設定檔本身 (`settings.json`, `.env`, ...) 放在根目錄.

## Hot reload

```js
await config.init({ appName: 'myapp', watch: true });
const id = config.registerReloadCallback(() => rebuildClients());
// config.unregisterReloadCallback(id); config.stopWatch();
```

## config 子命令 (服務 CLI)

服務自行掛載, 沒註冊就不存在, 不影響原有指令. 掛上後 build 結果直接跑 `<svc> config` (`package.json` 的 `bin` 指向 entry point).

```js
import fs from 'node:fs';
import * as config from '@bizshuk/nodejssdk/config';
import { registerDefault, runConfig } from '@bizshuk/nodejssdk/config/cli';

registerDefault('settings.json', fs.readFileSync(new URL('../config/example/settings.example.json', import.meta.url)));
await config.init({ appName: 'mysvc' });                       // 先 init, 寫入目標才會落在 ~/.config/mysvc
if (process.argv[2] === 'config') process.exit(await runConfig(process.argv.slice(3)));
```

| 指令 | 作用 |
| --- | --- |
| `config [--source]` | 合併後每個 key 的值與來源 (檔案 / `env X` / `default`); `--source` 加列被蓋掉的值 |
| `config --files` | 每個檔名實際解析到的路徑 |
| `config --update a.b=1 --delete c` | 寫 `~/.config/<app>/settings.local.json`; 值能 parse 成 JSON 就保留型別 |
| `config --append tags=x --remove-from tags=y` | 陣列加入 / 移除單一字串元素; `.env` 拒絕 |
| `--file <name>` / `--local` | 改寫 `config.yaml`, `config.local.yaml`, `settings.json`, `.env`, `.env.local` 等; `--local` 改寫工作目錄 |
| `config default [--file F] [--force] [--dry-run] [--local]` | 建立預設檔, 已存在只補缺的 key; 改寫前備份 `<file>.bak`, 最多 5 份 |

- 同一次指令任一項失敗 (例如 `a` 是數字卻寫 `a.b`) 整份檔案不寫.
- 寫完若更高優先的檔仍設了同 key, 輸出 `warning ... still overridden by`.
- `registerDefault` 重複註冊同一檔會報錯; 刻意覆蓋用 `setDefault`.
- 沒 `appName` 時 `config default` 拒絕執行, 除非 `--local`.
- vault 檔不可寫, 用 gosdk `config vault`.

## Vault

`.env.vault` 在 `init` 時自動解開, 解鎖靠 `VAULT_PASSWORD`, 或 `VAULT_TOKEN` + device key (`~/.config/gosdk/vault-device.key`, 可用 `VAULT_DEVICE_KEY_FILE` 改). 本 SDK 只讀: 建立 vault, 加 key, 發 token 都用 gosdk 的 `config vault` 子命令 (本 SDK 的 `config` 子命令也不寫 vault).

需要自己解檔時用 `config.vault.openVault(data, password)` / `config.vault.openWithToken(data, deviceKey, token)`; 錯誤型別 `WrongPassword`, `BadToken`, `TokenExpired`, `BadFormat`.

## 觀測性 (obs)

`@bizshuk/nodejssdk/obs`: metrics 送 VictoriaMetrics, traces 送 Tempo, logs 送 Loki. 全是 plain function call, 不用 decorator 或 auto-instrumentation. metric 名稱照 inf-grafana `metric-naming.md`.

```js
import * as obs from '@bizshuk/nodejssdk/obs';

obs.start();                                              // 程式入口最先呼叫; 心跳 service_build_info 自動送
obs.recordHTTP('GET', '/users/:id', 200, 0.012);          // route 用 template; 404 記 'unmatched'
obs.registerTask('fetch', 300);                           // 常駐 process 的 task, 啟動時宣告
obs.recordTask('fetch', 'success', 1.5);                  // success / failure / timeout / skipped
await obs.span('user.load', async () => repo.load(id));   // 錯誤記在 span 並重新拋出
obs.log.info('user loaded', { user_id: id });             // stdout JSON + Loki, 自動帶 trace_id
console.warn('cache miss %s', key, { user_id: id });      // start() 後 console.* 同樣進 Loki
obs.meter().createCounter('orders_created_total').add(1); // business metric
await obs.shutdown();                                     // 結束前 flush, 並還原 console
```

- `console` 接管: `debug` -> DEBUG, `log`/`info` -> INFO, `warn` -> WARN, `error` -> ERROR (Node 的 `(node:N) ...Warning:` 例外, 記為 WARN). 參數經 `util.format` 成為 `msg`, 最後一個 plain object 當 attrs.
- `obs.log.<level>(msg, attrs)` 與 `console.*` 輸出同一格式, 擇一即可; 新程式碼優先 `obs.log`, attrs 較明確.
- `start()` 之前的呼叫都是 no-op.

| 環境變數 | 預設 | 用途 |
| --- | --- | --- |
| `OTEL_RESOURCE_ATTRIBUTES` | | `service=<compose service 名>`; 沒設會落在 `service="unknown"` |
| `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` | `https://victoriametrics.local:8428/opentelemetry/v1/metrics` | 空字串關閉 |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | `https://tempo.local:4318/v1/traces` | 空字串關閉 |
| `LOKI_PUSH_URL` | `https://loki.local:3100/loki/api/v1/push` | 空字串關閉 |
| `OTEL_SDK_DISABLED` | | `true` 全關 (單元測試用) |
| `BUILD_VERSION` / `BUILD_COMMIT` | `dev` / `unknown` | 心跳 label |
| `LOG_LEVEL` | `INFO` | |
| `NODE_EXTRA_CA_CERTS` | | `.local` 是 inf 內部 CA: 容器 `/etc/inf-ca/ca.crt`, 開發機 `inf/config/ca/ca.crt` |

送不出去時 OTel 預設靜默; 排查加 `diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.WARN)`.

## 測試

測試間用 `config.resetForTests()` 清空狀態, 並把 `XDG_CONFIG_HOME` 指到暫存目錄, 避免讀到本機真實設定.
