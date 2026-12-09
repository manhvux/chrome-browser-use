<p align="center"><img src="assets/logo.png" width="96" alt="logo"></p>

# Browser Use MCP for Chrome (tiếng Việt)

Cho các trợ lý AI (Claude, Codex, Gemini, Cursor...) làm việc trong **chính Chrome bạn dùng hằng ngày**, với đăng nhập sẵn có, nhưng chỉ trong nhóm tab tím **AI**. Chạy trên macOS, Windows và Linux.

Tài liệu đầy đủ bằng tiếng Anh: [README.md](README.md).

## Cài đặt

Cần Node.js 22 trở lên và Google Chrome 116 trở lên.

```bash
git clone https://github.com/manhvux/chrome-browser-use.git
cd chrome-browser-use
npm install
npm run setup
```

`npm run setup` cài native host, liệt kê các profile Chrome để bạn chọn, mở cửa sổ profile và thư mục `extension`. Bạn bật **Developer mode** trong `chrome://extensions`, kéo thư mục `extension` thả vào trang, rồi bật **Allow access to file URLs**. Cuối cùng lệnh in cấu hình cho MCP client.

Trên macOS nên để thư mục dự án ngoài `~/Documents`, `~/Desktop`, `~/Downloads`.

## Kết nối MCP client

```bash
npm run config
```

Lệnh in sẵn câu lệnh cho Claude Code, Codex CLI, Gemini CLI và khối JSON cho Claude Desktop, Cursor, Antigravity. Với Gemini trên Mac, dán dòng lệnh vào Customize → Connectors → + Custom → Local MCP và chạy thêm `npm run launcher:install`.

## Lệnh hay dùng

| Lệnh | Việc |
|---|---|
| `npm run setup` | Cài lần đầu hoặc thêm profile |
| `npm run status` | Xem native host và profile đang kết nối |
| `npm run ext:install` | Cài lại native host sau khi đổi Node hoặc chuyển thư mục |
| `npm run uninstall-host` | Gỡ native host |
