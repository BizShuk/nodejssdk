# AGENTS.md — nodejssdk 技術脈絡

業務定義見 [README.md](README.md).

## 結構

```tree
src/config/
├── index.js     # 對外 export (subpath @bizshuk/nodejssdk/config)
├── config.js    # 分層載入, get/set, 目錄, sources, profile
├── formats.js   # dotenv / JSON / YAML 的 parse 與 write
├── vault.js     # .env.vault (ENV-VAULT-2) 解密: 密碼與 device token
└── watcher.js   # mtime polling 重新載入 + callback
test/fixtures/   # 由 gosdk 產生的 vault 與 token, 驗證跨語言相容
```

## 關鍵決策

- `行為對齊 gosdk/config`: gosdk 是規格的 owner, 本 repo 跟隨.
- `純 ESM JavaScript, 無 build step`: 只依賴 `yaml`, 加解密用 `node:crypto`.
- `入口叫 init 而非 default`: `default` 在 ESM 是保留的 export 名稱.
- `vault 只讀`, `watcher 用 polling`: 同 pythonsdk.
