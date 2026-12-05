# 自检 API 供应商适配设计

## v0.4.19：接受部分答案（2026-12-05）

双API传输正常结束后，判定从“所有答案及必需依据齐全”改为“至少有一道预期题目的可识别非空答案”。部分结果不为漏题或缺依据重试／回退／停止，使用dual_partial状态持久化所有题位与缺项；主API两种注入均只转发非空答案，不传缺项占位、不编造依据、不声称所有检查通过。显式ID／index先预留对应题位，只有无可识别编号的条目才按原位置恢复，避免中间漏题导致后续答案前移。

完全没有可用题目答案时仍可补救一次，再按原失败处理；真实网络／协议／供应商错误不放宽。可选复盘补救保留，但首次已有答案不被复盘重试的较差／失败自检覆盖。完整结果沿用原状态；单API无新接收门槛，UI统一缺项文案。未改请求协议、计时、密钥存储或付费调用次数上限。

## v0.4.18：等待时间统一（2026-11-23）

timeoutSeconds统一规范化为整数60～900秒，默认仍150秒；空值或非法输入回到默认，旧的有效数值保留。设置加载、管理器输入、API配置保存／回切、生成与连接测试使用同一规范化函数。首次、瞬时错误重试、格式／复盘补救都使用此值，取消重试内部的60秒硬限制。流式前台无数据上限为此值，单次前台总上限3倍；非流式单次总上限为此值。连接测试仍仅发简短OK请求，不带聊天或问题，不代表实际自检时延。

保留至多一次补救和原失败处理，不改变协议、供应商参数或模型选择。v0.4.17后台保护仍独立限制累计后台10分钟，并不随前台设置无限延长。重试信息仅在展示时添加一次，用attempts或明确的自动重试记录判断，不再把“请手动重试”当成已自动重试。这里只调整插件计时，不能延长上游服务／代理自己的断连时限。

## v0.4.9：独立自检流式接收（2026-10-20）

`dualApi.stream` 默认 true，API配置白名单保存该开关；缺字段的旧配置使用默认值，显式 false 保留。浏览器仍仅请求酒馆同源后端，主API不受该开关影响。连接测试强制非流式，只发简短OK消息。

`buildGenerationRequest` 转发 stream 开关，由酒馆后端处理 OpenAI兼容/两个Plan/DeepSeek/GLM、Claude Messages、Gemini streamGenerateContent（含 alt=sse）。Gemini官方兼容思考档位路线也保留原有路由。原生 SSE 与 OpenAI delta 各自解码，忽略思考、签名、工具参数和非首候选，只积累最终文本。

接收器处理分块UTF-8、CRLF/CR/LF、注释心跳、多行data、结束包及无Content-Type的旧酒馆转发；JSON返回可兼容。HTTP错误、流内错误、空回复、无结束标记的断流、长度截断和内容限制不接受为完整成功。缓冲/输出有2MiB保护。只在完成后交回原XML完整性检查，不边收边注入。

无数据计时在收到响应头或非空字节时重置；默认150秒无数据、450秒前台总上限。v0.4.18起精简重试跟随设置，不再单独限制60/180秒。总时限避免心跳使请求无限挂起。取消或失败会清理计时器、取消reader；重复请求使用新缓冲区，沿用至多一次补救及原来的停止/回退策略。

兼容层不自动猜测中转协议或付费重试其他端点。不支持流式时给出关闭开关的明确提示；供应商不遵守流式参数而返回普通JSON时仍可读取。请求前长期思考且不回任何数据仍可能超时，流式不能保证所有账户/代理都正常。

错误按结构化code分类，修复此前通用中文文案含“密钥”导致200空回误判认证失败；短错误类别不回显上游payload/密钥。模拟SSE、虚拟时钟、真实本机酒馆后端转发合同及隔离页面测试，不等同真实供应商账户联调。

依据：[OpenAI流式文档](https://developers.openai.com/api/docs/guides/streaming-responses)、[Gemini流式接口](https://ai.google.dev/api/generate-content#method:-models.streamgeneratecontent)、[Claude流式事件](https://platform.claude.com/docs/en/build-with-claude/streaming)。使用 OpenAI Docs 技能核对兼容流格式，不改变旧版本的模型或端点选择。

下文为 v0.4.3 及更早设计记录，涉及“非流式”的旧范围以本节更新为准。

核对日期：2026-09-26。基线：正式版 v0.4.1，提交 `e32802c501a425217e39446c0bbd0bcecc52678e`。
当前版本为正式版 v0.4.3；实现与模拟测试已完成。发布不等于已完成真实供应商联调或移动端交互验收，详见文末测试范围。

## v0.4.3：请求参数与附加提示词

2026-09-26 实现，2026-09-27 随正式版 0.4.3 发布；旧版 0.4.2 不包含以下内容：

- “插件设置 → 双 API 调用设置”增加温度、Top P、思考强度，不新增第七个标签页。空值不发送，保留供应商默认；0 不误判为空。温度接受 0–2（Claude 为 0–1），Top P 接受 0–1，具体模型仍可能有更严格限制。通常只调温度或 Top P 之一。
- 思考档位提供默认／低／中／高，当前只开放给 OpenAI、自定义兼容及 Google Gemini。通过 reasoning_effort 发送，非所有模型都支持；不提供通用“关闭思考”。Plan、GLM、DeepSeek、原生 Claude 暂不透传该字段，避免把一种协议的参数直接套给另一种协议。
- **Google 原生预设的特殊行为**：默认档沿用原生 generateContent；用户明确选择低／中／高且地址为官方 HTTPS 根地址时，生成改走同一 Google 官方的 /v1beta/openai/chat/completions，避免旧酒馆丢失 thinkingConfig。模型列表保持原生。第三方原生代理、不同路径／协议不会自动改到 Google；会提示恢复默认或用户自行配置其兼容入口。UI 已说明此选择的效果。
- 所有副 API 默认最大回复长度统一 8192：新配置、缺失／空值／非法值回退、旧 2000 默认值迁移、重置按钮及适配层。保留既有手动数值（如 4096）；“恢复默认参数”可切为 8192，同时清空三项可选参数。不更改酒馆主 API 的设置。上限仍为 12000，思考模型可能将思考与回答合计，8192 不是无条件杜绝空回的保证。
- 新增默认空白的“前置附加提示词”：放在自检 system 消息开头，插件原有输出约束随后保留。普通及精简重试均使用；不直接添加到主 API 请求。不会内置破限文本或承诺解除供应商限制。
- 连接测试使用当前请求参数，但不携带附加提示词／聊天／角色资料；新增参数变化会让旧测试结果失效。切换供应商清空密钥、模型和三项可选参数，保留回复长度与附加提示词。编辑先存草稿，保存才影响自检。
- 可选字段只允许上述固定字段，不允许通过任意 JSON 覆盖鉴权、消息、流式设置或地址。错误仍为简短类别，不回显提示词与密钥。新版 GPT / Claude 可能拒绝采样参数，400 提示恢复默认；本地范围校验不能替代服务端的模型能力校验。

本次依据 [OpenAI Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)、[Gemini 官方 OpenAI 兼容接口](https://ai.google.dev/gemini-api/docs/openai)、[Gemini 思考说明](https://ai.google.dev/gemini-api/docs/generate-content/thinking)、[Claude Messages](https://platform.claude.com/docs/en/api/messages/create)。使用 OpenAI Docs 技能核对参数，不根据非官方“破限”教程实现。

验证：80 项自动测试全部通过、0 跳过（其中 19 项加载本机酒馆实际后端），包含真实转发的温度／Top P／reasoning_effort、8192 默认、保存／放弃草稿、提示词隔离、旧功能回归。另以实际设置渲染函数和 CSS 在隔离 Edge 中检查 360px / 980px 布局、默认值和无横向溢出，查看截图。没有付费调用、没有修改正在使用的酒馆，真实账户与手机实机联调仍待用户安排。

## 范围与架构

`api-providers.mjs` 管理供应商元数据、地址校验、酒馆转发请求构建、模型 ID 提取、最终文本读取和安全错误提示。
`index.js` 保留已有自检问题构造、保存草稿、补救重试、复盘、正文注入和失败回退流程，只接入统一适配入口。

浏览器只请求同源的 `/api/backends/chat-completions/status` 或 `/generate`。
不从手机浏览器直连供应商，不引入 CORS 代理，不修改酒馆主 API 设置。

| 供应商 | 默认基础地址 | 酒馆转发源 / 供应商协议 | 模型获取 |
| --- | --- | --- | --- |
| 火山方舟 Plan | `https://ark.cn-beijing.volces.com/api/plan/v3` | custom / OpenAI Chat Completions | 手动 |
| 百度千帆 Plan | `https://qianfan.baidubce.com/v2/tokenplan/personal` | custom / OpenAI Chat Completions | 手动 |
| OpenAI / GPT | `https://api.openai.com/v1` | custom / OpenAI Chat Completions | /models + 手动 |
| DeepSeek | `https://api.deepseek.com` | custom / OpenAI Chat Completions | /models + 手动 |
| Claude | `https://api.anthropic.com/v1` | claude / Messages | /models + 手动 |
| Gemini | `https://generativelanguage.googleapis.com` | makersuite / generateContent | /v1beta/models + 手动 |
| GLM | `https://open.bigmodel.cn/api/paas/v4` | custom / OpenAI Chat Completions | 手动 |
| 自定义兼容 | 用户填写 | custom / OpenAI Chat Completions | 尝试 /models + 手动 |

“手动”表示未把该套餐的 /models 当成官方保证，并不表示生成接口不可用。
模型列表不做静态枚举、不自动选第一个、不覆盖用户已保存的 ID。分页接口当前只显示酒馆转发取得的首批，缺少的模型可手填。列表不保证每个 ID 都支持文本生成。

## 协议差异

- OpenAI 兼容类发送 Bearer 密钥，保留 Plan 和自定义路径，只追加 /chat/completions。
- GPT 使用 `max_completion_tokens`；其他兼容类使用 `max_tokens`。默认省略 temperature、top_p 和惩罚参数，减少推理模型拒绝请求的情况。使用酒馆 custom 源；本地可选参数透传差异见上节。
- Claude 使用酒馆原生源，由酒馆转成 system/messages、max_tokens，并加 `x-api-key` 与 `anthropic-version: 2023-06-01`。适配层优先读取保留的原生 content 文本块，跳过 thinking/tool_use。
- Gemini 使用酒馆原生源，由酒馆转成 systemInstruction、contents、user/model、generationConfig，并选择 generateContent。输入可带 models/ 前缀，发送前移除。读取候选最终文本，排除 thought。
- 模型列表借用酒馆 custom status 路由，Claude 使用 x-api-key，Gemini 使用 x-goog-api-key，并覆盖 Authorization 为空，避免借用主接口保存的密钥。
- 所有独立自检固定非流式；不新增 SSE 解析。主 API 正文流式生成未改。
- 不把 reasoning_content 或 thinking 当作答案。没有最终文本时返回简短错误，交给已有重试／回退逻辑。

## 配置、安全与容错

旧设置缺少 provider 时迁移为 custom；不重置原地址、密钥、模型或其他自检参数。
明确选择另一供应商时清空当前草稿密钥、模型和可选请求参数，并填入该供应商默认地址；保存前不影响已保存配置。
不自动发起模型列表／连接请求，只有用户点击或正常自检生成才请求。

地址只接受 HTTP(S)，拒绝用户名密码、查询参数和片段；密钥放独立字段。不把 /responses 静默改写为 Chat Completions。
火山 Agent Plan 保留 /api/plan/v3；Coding Plan 可手填 /api/coding/v3。千帆保留 /v2/tokenplan/personal。
不会在失败时切换到另一家 API 或套餐按量付费地址。原有“退回单 API”仍由用户设置控制。
套餐密钥不同于普通 API 密钥；实际用途、模型及额度以用户套餐授权为准。

插件错误只显示类别和排查方向，不显示供应商原始错误正文，避免回显密钥、角色资料或聊天内容。
密钥仍保存在酒馆插件设置中（不是额外加密的秘密保险箱），与原版一致。酒馆服务端自身日志行为不由插件控制；分享酒馆日志前仍应脱敏。

连接测试使用当前草稿，只发一句固定测试文字，不带角色卡／聊天／题目，不写入自检结果，不自动保存。
测试最多发起一次插件请求，不自动做插件层重试；实际供应商调用次数还受酒馆后端内部重试影响。
连接状态和“模型列表成功”分开显示。测试期间配置改变时，旧结果不标记到新配置。
模型列表请求有20秒超时和取消／过期结果隔离。自检等待范围自v0.4.18起为60～900秒，瞬时错误最多一次精简重试。
认证、参数、模型错误不进行插件层重试；限流／可识别服务器错误可重试。明确关闭重试标记不会被错误文字再次触发。

## 酒馆版本与边界

隔离合同测试使用本机 `SillyTavern-1.12.14/src/endpoints/backends/chat-completions.js` 和 `src/prompt-converters.js` 的实际代码。
测试把 fetch、配置读取和 Express 响应替换为模拟对象，不启动酒馆、不读取真实密钥、不调用供应商。
JSON 编码的 include/exclude 参数使用等价 JSON 测试替身，未替换正在使用的酒馆后端。

Claude/Gemini 的最终转换由安装的酒馆版本负责：旧酒馆对新模型名可能把系统指令并入用户消息、选择不同 API 版本，或丢失原始错误码／结束原因。遇到原生接口失败应先升级酒馆并重试。
本机 Gemini 生成后端使用 URL 的 key 参数；模型列表使用 x-goog-api-key。插件只把密钥交给同源酒馆，且不记录该 URL。
本机旧 Claude/Gemini 后端会把上游认证等错误折叠成 HTTP 500 + error:true，此时不盲目重试，提示检查配置。
不在本轮修改酒馆后端以绕过这些限制。

不包含：Responses 专用模型、Azure OpenAI、Vertex AI OAuth、Bedrock、音频／图像／视频输入输出、工具调用、原生自检流式、模型分页完整同步。
自定义模式支持 OpenAI Chat Completions 协议，不等于任意名为“OpenAI 兼容”的服务都完全兼容。需要 GPT 参数的兼容服务可选 OpenAI 预设后填写其地址。
不能从模拟测试推断真实账户、Plan 用途授权、地域网络或新模型一定可用；发布前仍需真实接口及桌面／手机酒馆交互验收。

## 官方文档依据

以下为核对时使用的官方页面，不使用第三方教程作为协议依据：

- 火山 [Agent Plan 接入其他工具](https://docs.volcengine.com/docs/ark/agent-plan-enterprise-other-tools?lang=zh)：OpenAI 兼容基础路径 /api/plan/v3；另有 [Coding Plan 入门](https://docs.volcengine.com/docs/ark/coding-plan-personal-get-started?lang=zh) 的 /api/coding/v3，不混用。
- 百度 [Token Plan 快速开始](https://cloud.baidu.com/doc/qianfan/s/kmracfgi2) 与 [Cherry Studio 接入](https://cloud.baidu.com/doc/qianfan/s/hmrad6pbq)：专属密钥及 /v2/tokenplan/personal。
- OpenAI [Create chat completion](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)：max_completion_tokens、旧 max_tokens 与推理模型兼容限制。OpenAI Docs 技能据此指导 GPT 参数分支。
- DeepSeek [Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion/) 与 [API 首页](https://api-docs.deepseek.com/)：OpenAI 兼容地址、消息和输出长度参数。
- Claude [Messages](https://platform.claude.com/docs/en/api/messages/create) 与 [Models](https://platform.claude.com/docs/en/api/models/list)：原生消息、鉴权、文本内容块和模型列表。
- Gemini [generateContent](https://ai.google.dev/api/generate-content)、[Models](https://ai.google.dev/api/models) 与 [API 参考](https://ai.google.dev/api)：原生请求、候选文本、模型列表和密钥。
- 智谱 [对话补全（官方 Markdown）](https://docs.bigmodel.cn/api-reference/模型-api/对话补全.md)：/api/paas/v4/chat/completions、Bearer、messages 和 max_tokens。网页访问不稳定，已直接读取官方 Markdown 核对。

## 测试

无需安装依赖，Node 22+：

```powershell
node --check index.js
node --check api-providers.mjs
node --test --test-reporter=spec tests/*.test.mjs
git diff --check
```

若有本机酒馆源码，额外启用真实后端合同测试：

```powershell
$env:ST_SOURCE_ROOT = 'E:\Sillytavern\SillyTavern-1.12.14'
node --test --test-reporter=spec tests/*.test.mjs
```

原 v0.4.2 发布时结果：60 项全部通过，0 失败，0 跳过（设置了 ST_SOURCE_ROOT）。本地最新请求参数改动共 80 项；未设置 ST_SOURCE_ROOT 时会跳过 19 项酒馆合同测试，其余 61 项仍可独立运行。
涵盖八家请求、路径、鉴权、最终文本、配置兼容、列表失败手填、过期结果、测试连接隔离、认证不重试、精简重试、正式版身份与开场白代码围栏回归。
语法、版本 JSON 和 git diff --check 通过。未使用真实 API 密钥；未做真实浏览器视觉／移动端交互测试。
