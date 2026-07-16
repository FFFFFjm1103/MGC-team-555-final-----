const express = require('express');
const cors = require('cors');
const multer = require('multer');
const axios = require('axios');
const FormData = require('form-data');

const app = express();
const upload = multer();

app.use(cors());
app.use(express.json());
app.use(express.static('pure_html'));

// 3条Dify工作流配置
const WORKFLOWS = {
    design: {
        apiKey: 'app-zJENJwsYCygaNUy1Q7oEjZPy',
        inputVar: 'file',
        name: '概要设计'
    },
    performance: {
        apiKey: 'app-N0nLsbqQKw8TH6ESW2CvcqAt',
        inputVar: 'PRD',
        name: '性能评估'
    },
    standards: {
        apiKey: 'app-YhLJu4Xu3BW4t8Ba5RRomNXV',
        inputVar: 'file',
        name: '规范约束'
    }
};

const CHAT_API_KEY = 'app-V5pXUv21WCQdlJuE1zLm1UNZ';

const DIFY_BASE_URL = 'https://aigc.midea.com/dify/server';

// 内存存储异步任务结果
const taskStore = new Map();

function generateTaskId() {
    return 'task_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
}

// ===== 1. 文件上传接口 =====
app.post('/api/dify/upload', upload.single('file'), async (req, res) => {
    try {
        console.log(`\n[文件上传] 文件名: ${req.file.originalname}, 大小: ${req.file.size} bytes`);

        const formData = new FormData();
        formData.append('file', req.file.buffer, {
            filename: req.file.originalname,
            contentType: req.file.mimetype
        });
        formData.append('user', req.body.user);
        formData.append('type', 'DOCUMENT');

        // 使用任意一个API Key上传文件(3个工作流共用同一个file_id)
        const response = await axios.post(
            `${DIFY_BASE_URL}/v1/files/upload`,
            formData,
            {
                headers: {
                    'Authorization': `Bearer ${WORKFLOWS.design.apiKey}`,
                    ...formData.getHeaders()
                }
            }
        );

        console.log(`[文件上传] 成功! file_id: ${response.data.id}`);
        res.json(response.data);
    } catch (error) {
        console.error(`[文件上传] 失败:`, error.response?.data || error.message);
        res.status(error.response?.status || 500).json({
            error: error.response?.data || error.message
        });
    }
});

// ===== 2. 异步启动3个工作流 (立即返回taskId) =====
app.post('/api/dify/run-all-workflows-async', async (req, res) => {
    const { fileId, user } = req.body;
    const taskId = generateTaskId();

    console.log(`\n[异步任务] 创建任务 ${taskId}, file_id: ${fileId}`);

    taskStore.set(taskId, {
        status: 'running',
        createdAt: Date.now(),
        fileId,
        user,
        results: {}
    });

    res.json({ taskId, status: 'running' });

    (async () => {
        try {
            const requests = Object.entries(WORKFLOWS).map(([key, config]) => {
                const requestBody = {
                    inputs: {
                        [config.inputVar]: {
                            transfer_method: "local_file",
                            upload_file_id: fileId,
                            type: "document"
                        }
                    },
                    response_mode: "blocking",
                    user: user
                };

                console.log(`[${taskId}] [${config.name}] 发起请求`);

                return axios.post(
                    `${DIFY_BASE_URL}/v1/workflows/run`,
                    requestBody,
                    {
                        headers: {
                            'Authorization': `Bearer ${config.apiKey}`,
                            'Content-Type': 'application/json'
                        }
                    }
                ).then(response => {
                    console.log(`[${taskId}] [${config.name}] ✓ 执行成功`);
                    return {
                        key: key,
                        success: true,
                        data: response.data
                    };
                }).catch(error => {
                    console.error(`[${taskId}] [${config.name}] ✗ 执行失败:`, error.response?.data || error.message);
                    return {
                        key: key,
                        success: false,
                        error: error.response?.data || error.message
                    };
                });
            });

            const results = await Promise.all(requests);

            const response = {
                design: results.find(r => r.key === 'design'),
                performance: results.find(r => r.key === 'performance'),
                standards: results.find(r => r.key === 'standards')
            };

            const task = taskStore.get(taskId);
            if (task) {
                task.status = 'completed';
                task.results = response;
                task.completedAt = Date.now();
            }

            const successCount = results.filter(r => r.success).length;
            console.log(`[${taskId}] 完成! 成功: ${successCount}/3`);

        } catch (error) {
            console.error(`[${taskId}] 异常:`, error.message);
            const task = taskStore.get(taskId);
            if (task) {
                task.status = 'failed';
                task.error = error.message;
            }
        }
    })();
});

// ===== 3. 查询异步任务结果 =====
app.get('/api/dify/task/:taskId', (req, res) => {
    const { taskId } = req.params;
    const task = taskStore.get(taskId);

    if (!task) {
        return res.status(404).json({ error: 'Task not found' });
    }

    if (task.status === 'completed') {
        res.json({
            status: 'completed',
            results: task.results,
            duration: task.completedAt - task.createdAt
        });
    } else if (task.status === 'failed') {
        res.json({
            status: 'failed',
            error: task.error
        });
    } else {
        res.json({
            status: 'running',
            duration: Date.now() - task.createdAt
        });
    }
});

// ===== 4. 同步并行调用3个工作流 (向后兼容) =====
app.post('/api/dify/run-all-workflows', async (req, res) => {
    const { fileId, user } = req.body;

    try {
        console.log(`\n[并行执行] 开始调用3个工作流, file_id: ${fileId}`);

        const requests = Object.entries(WORKFLOWS).map(([key, config]) => {
            const requestBody = {
                inputs: {
                    [config.inputVar]: {
                        transfer_method: "local_file",
                        upload_file_id: fileId,
                        type: "document"
                    }
                },
                response_mode: "blocking",
                user: user
            };

            console.log(`[${config.name}] 发起请求, 输入变量: ${config.inputVar}`);

            return axios.post(
                `${DIFY_BASE_URL}/v1/workflows/run`,
                requestBody,
                {
                    headers: {
                        'Authorization': `Bearer ${config.apiKey}`,
                        'Content-Type': 'application/json'
                    }
                }
            ).then(response => {
                console.log(`[${config.name}] ✓ 执行成功`);
                return {
                    key: key,
                    success: true,
                    data: response.data
                };
            }).catch(error => {
                console.error(`[${config.name}] ✗ 执行失败:`, error.response?.data || error.message);
                return {
                    key: key,
                    success: false,
                    error: error.response?.data || error.message
                };
            });
        });

        const results = await Promise.all(requests);

        const response = {
            design: results.find(r => r.key === 'design'),
            performance: results.find(r => r.key === 'performance'),
            standards: results.find(r => r.key === 'standards')
        };

        const successCount = results.filter(r => r.success).length;
        console.log(`[并行执行] 完成! 成功: ${successCount}/3`);

        res.json(response);
    } catch (error) {
        console.error(`[并行执行] 异常:`, error.message);
        res.status(500).json({
            error: error.message
        });
    }
});

// ===== 5. 单个工作流调用接口(备用) =====
app.post('/api/dify/workflow/:type', async (req, res) => {
    const { type } = req.params;
    const { fileId, user } = req.body;

    const config = WORKFLOWS[type];
    if (!config) {
        return res.status(400).json({ error: `未知的工作流类型: ${type}` });
    }

    try {
        console.log(`\n[单个执行] ${config.name}, file_id: ${fileId}`);

        const requestBody = {
            inputs: {
                [config.inputVar]: {
                    transfer_method: "local_file",
                    upload_file_id: fileId,
                    type: "document"
                }
            },
            response_mode: "blocking",
            user: user
        };

        const response = await axios.post(
            `${DIFY_BASE_URL}/v1/workflows/run`,
            requestBody,
            {
                headers: {
                    'Authorization': `Bearer ${config.apiKey}`,
                    'Content-Type': 'application/json'
                }
            }
        );

        console.log(`[${config.name}] 执行成功`);
        res.json(response.data);
    } catch (error) {
        console.error(`[${config.name}] 执行失败:`, error.response?.data || error.message);
        res.status(error.response?.status || 500).json({
            error: error.response?.data || error.message
        });
    }
});

// ===== 6. Dify 对话接口 =====
app.post('/api/dify/chat', async (req, res) => {
    const { query, conversationId, user } = req.body;

    try {
        console.log(`\n[对话] 用户: ${user}, 问题: ${query.substring(0, 50)}...`);

        const response = await axios.post(
            `${DIFY_BASE_URL}/v1/chat-messages`,
            {
                inputs: {},
                query: query,
                response_mode: 'blocking',
                conversation_id: conversationId || '',
                user: user
            },
            {
                headers: {
                    'Authorization': `Bearer ${CHAT_API_KEY}`,
                    'Content-Type': 'application/json'
                }
            }
        );

        console.log(`[对话] ✓ 回复成功, conversation_id: ${response.data.conversation_id}`);
        res.json(response.data);
    } catch (error) {
        console.error(`[对话] ✗ 失败:`, error.response?.data || error.message);
        res.status(error.response?.status || 500).json({
            error: error.response?.data || error.message
        });
    }
});

// ===== 7. 健康检查 =====
app.get('/api/health', (req, res) => {
    res.json({
        status: 'ok',
        workflows: Object.keys(WORKFLOWS),
        timestamp: new Date().toISOString()
    });
});

// 启动服务器
const PORT = 3000;
app.listen(PORT, () => {
    console.log(`\n========================================`);
    console.log(`  TechBridge 代理服务器启动成功!`);
    console.log(`========================================`);
    console.log(`  访问地址: http://localhost:${PORT}`);
    console.log(`  首页:     http://localhost:${PORT}/index.html`);
    console.log(`  新建方案: http://localhost:${PORT}/new-project.html`);
    console.log(`========================================`);
    console.log(`  已配置工作流:`);
    Object.entries(WORKFLOWS).forEach(([key, config]) => {
        console.log(`  - ${config.name} (变量: ${config.inputVar})`);
    });
    console.log(`========================================\n`);
});
