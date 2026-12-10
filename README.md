# nodejssdk

平台工作區的 Node.js 共用函式庫. 目前提供 `@bizshuk/nodejssdk/config`: 與 [gosdk/config](https://github.com/bizshuk/gosdk/tree/master/config) 相同的分層設定載入, 讓 Node 服務與 Go 服務讀同一組設定檔.

## 安裝

```bash
pnpm add github:bizshuk/nodejssdk
```

## 使用

```js
import * as config from '@bizshuk/nodejssdk/config';

await config.init({ appName: 'myapp', defaultValue: '{"server": {"port": 8080}}' });
config.getInt('server.port');   // 檔案 > SERVER_PORT env > defaultValue
config.getAppDataDir();         // ~/.config/myapp/data
```

## 設定優先權 (低到高)

`defaultValue` < OS env < `config.yaml` < `config.local.yaml` < `settings.json` < `settings.local.json` < `.env` < `.env.vault` < `.env.local.vault` < `.env.local`

- 搜尋目錄: `.`, `./conf`, `<XDG_CONFIG_HOME 或 ~/.config>/<appName>`; 每個檔名各自取第一個找到的目錄.
- Key 不分大小寫, 巢狀用 `.`; env 名稱 = `UPPER(key)` 並把 `.` 換成 `_`.
- `.env.vault` 與 gosdk 同格式 (`ENV-VAULT-2`), 以 `VAULT_PASSWORD` 或 `VAULT_TOKEN` (+ `~/.config/gosdk/vault-device.key`) 解鎖; 本 SDK 只讀不寫, 建立與發 token 用 gosdk 的 `config vault` 子命令.
- `init({ watch: true })` 會在設定檔變動時重新載入並呼叫 `registerReloadCallback` 註冊的 callback.
- `isProduction()`: `PROFILE` 為 `production` 或 `prod` 才為真.

## 開發

```bash
pnpm run run:setup && pnpm test
```
