# 对话功能迁移文档

## 概述

在 `tech-solution.html` 中集成了 Dify `/chat-messages` API 的纯对话功能。用户通过右侧聊天框输入文本 → 前端调用本地 CORS 代理 → 代理转发到 Dify → AI 回复显示在聊天面板。

## 涉及文件

| 文件 | 类型 | 说明 |
|------|------|------|
| `cors-proxy.py` | **新增** | 本地 CORS 代理服务器 |
| `tech-solution.html` | **修改** | 替换 `sendChatMessage()` 为真实 API 调用 |
| `new-project.html` | **已还原**（不计入） | 上传/工作流代码已还原为模拟 |

---

## 1. `cors-proxy.py`（新增文件）

```python
import http.server
import json
import ssl
import urllib.request
import urllib.error

PORT = 8765
DIFY_BASE = 'https://aigc.midea.com/dify/server/v1'
CHAT_API_KEY = 'Bearer app-V5pXUv21WCQdlJuE1zLm1UNZ'

class CORSProxy(http.server.BaseHTTPRequestHandler):
    def _send_cors(self):
        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, Authorization, AIGC-USER')
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_OPTIONS(self):
        self._send_cors()

    def do_POST(self):
        content_length = int(self.headers.get('Content-Length', 0))
        body = self.rfile.read(content_length)

        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE

        url = DIFY_BASE + '/chat-messages'
        req = urllib.request.Request(url, data=body, method='POST')
        req.add_header('Content-Type', 'application/json')
        req.add_header('Authorization', CHAT_API_KEY)
        req.add_header('AIGC-USER', 'yujj118')

        try:
            with urllib.request.urlopen(req, context=ctx) as resp:
                data = resp.read()
                self.send_response(resp.status)
                self.send_header('Access-Control-Allow-Origin', '*')
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(data)
        except urllib.error.HTTPError as e:
            err_body = e.read()
            self.send_response(e.code)
            self.send_header('Access-Control-Allow-Origin', '*')
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(err_body)

if __name__ == '__main__':
    server = http.server.HTTPServer(('0.0.0.0', PORT), CORSProxy)
    print(f'CORS Proxy running on port {PORT}...')
    server.serve_forever()
```

**启动方式：** `python cors-proxy.py`（需在后台保持运行）

---

## 2. `tech-solution.html` 修改点

### 2.1 添加 `callDifyChat()` 函数

在 `sendChatMessage()` 函数后面新增（原文件第 1268-1286 行）：

```js
async function callDifyChat(query) {
    const resp = await fetch('http://127.0.0.1:8765/chat-messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            inputs: {},
            query: query,
            response_mode: 'blocking',
            conversation_id: '',
            user: 'yujj118',
        }),
    });
    if (!resp.ok) {
        const errText = await resp.text();
        throw new Error(resp.status + ' ' + errText);
    }
    const json = await resp.json();
    return json.answer;
}
```

### 2.2 修改 `sendChatMessage()` 函数中的 AI 回复逻辑

**原始代码**（模拟回复，约在添加用户消息后）：

```js
// 模拟AI回复
setTimeout(() => {
    const aiMsg = document.createElement('div');
    aiMsg.className = 'chat-msg-ai';
    aiMsg.innerHTML = `
        <div class="chat-msg-ai-header">
            <div class="chat-avatar-ai"></div>
            <span class="chat-msg-ai-name">AI架构师</span>
        </div>
        <div class="chat-msg-ai-time">...</div>
        <div class="chat-msg-ai-bubble">这是模拟回复...</div>
    `;
    chatMessages.appendChild(aiMsg);
}, 1000);
```

**替换为：**

```js
// 调用 Dify 对话工作流
callDifyChat(message).then(reply => {
    const aiTime = new Date();
    const aiTimeStr = aiTime.getFullYear() + '-' + 
        String(aiTime.getMonth()+1).padStart(2,'0') + '-' + 
        String(aiTime.getDate()).padStart(2,'0') + ' ' + 
        String(aiTime.getHours()).padStart(2,'0') + ':' + 
        String(aiTime.getMinutes()).padStart(2,'0') + ':' + 
        String(aiTime.getSeconds()).padStart(2,'0');

    const aiMsg = document.createElement('div');
    aiMsg.className = 'chat-msg-ai';
    aiMsg.innerHTML = `
        <div class="chat-msg-ai-header">
            <div class="chat-avatar-ai"></div>
            <span class="chat-msg-ai-name">AI架构师</span>
        </div>
        <div class="chat-msg-ai-time">${aiTimeStr}</div>
        <div class="chat-msg-ai-bubble">${reply}</div>
    `;
    chatMessages.appendChild(aiMsg);
    chatMessages.scrollTop = chatMessages.scrollHeight;
}).catch(err => {
    const aiMsg = document.createElement('div');
    aiMsg.className = 'chat-msg-ai';
    aiMsg.innerHTML = `
        <div class="chat-msg-ai-header">
            <div class="chat-avatar-ai"></div>
            <span class="chat-msg-ai-name">系统提示</span>
        </div>
        <div class="chat-msg-ai-bubble" style="color:#ef4444;">调用失败: ${err.message}</div>
    `;
    chatMessages.appendChild(aiMsg);
    chatMessages.scrollTop = chatMessages.scrollHeight;
});
```

### 2.3 添加 `localStorage` 清理（可选，非核心）

原文件第 802 行，脚本开头添加：

```js
localStorage.removeItem('difyAnalysisResult');
```

此行用于清除之前上传文件分析工作流残留的数据，如果你迁移到别的项目且没有使用上传/分析工作流，可以省略。

---

## 3. 迁移步骤

1. **复制 `cors-proxy.py` 到目标项目**
2. **修改代理中的配置**（如需更换）：
   - `CHAT_API_KEY`：Dify 的 Chat API Key（Bearer token）
   - `AIGC-USER` header 中的用户名
3. **在目标项目的聊天页面中**：
   - 添加 `callDifyChat()` 函数
   - 将 `sendChatMessage()` 中原来的模拟 AI 回复逻辑替换为调用 `callDifyChat(message).then(reply => {...})`
4. **启动代理：** `python cors-proxy.py`（默认端口 8765）

---

## 4. 依赖说明

- Python 3.x（运行 CORS 代理）
- 目标项目需能访问 `127.0.0.1:8765`（即代理需和浏览器在同一台机器或可网络互通）
- Dify API 地址：`https://aigc.midea.com/dify/server/v1`

---

## 5. 不需要的代码

以下是我们做了但**不属于对话功能**的改动，迁移时无需包含：

- `new-project.html` 中文件上传 + 工作流调用的代码（已还原）
- `tech-solution.html` 中的 markdown→HTML 风险卡片渲染 IIFE（已删除）
- `dify_result.json`（仅用于调试参考）
