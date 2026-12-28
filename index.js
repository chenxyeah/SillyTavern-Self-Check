import {
    API_PROVIDERS, providerId, getProvider, normalizeEndpoint, connectionSignature, switchProvider,
    buildGenerationRequest, buildModelsRequest, extractModelIds, readGenerationText,
    requestProvider, testConnection, DEFAULT_MAX_TOKENS, normalizeMaxTokens, reasoningOptions, requestParameters,
} from './api-providers.mjs';
import {
    COMMON_ERROR_HELP, searchErrorHelp, normalizeHelpIds, getApiErrorHelpIds, getResultHelpIds, getLogHelpIds,
} from './error-help.mjs';
import { createGenerationWatchdog } from './request-lifecycle.mjs';

const STSC_MODULE = 'sillytavern_self_check';
const STSC_FOLDER = 'third-party/SillyTavern-Self-Check';
const STSC_CHAT_META_KEY = 'sillytavern_self_check_latest';
const STSC_VERSION = '0.4.23';
const STSC_DEV_MODULE = 'sillytavern_self_check_dev';
const STSC_DEV_MIGRATION_BACKUP = 'sillytavern_self_check_before_dev_import';
const STSC_LOG_LIMIT = 500;
const STSC_DUAL_TIMEOUT_MIN = 60;
const STSC_DUAL_TIMEOUT_MAX = 900;
const STSC_DUAL_TIMEOUT_DEFAULT = 150;
const STSC_CHECK_TAG = 'stsc_self_check';
const STSC_RESPONSE_TAG = 'stsc_response';
const STSC_CHECK_OPEN_RE = /<stsc_self_check\b[^>]*>/i;
const STSC_CHECK_CLOSE_RE = /<\/stsc_self_check>/i;
const STSC_REVIEW_OPEN_RE = /<stsc_previous_review\b[^>]*>/i;
const STSC_REVIEW_CLOSE_RE = /<\/stsc_previous_review>/i;
const STSC_RESPONSE_OPEN_RE = /<stsc_response\b[^>]*>/i;
const STSC_RESPONSE_CLOSE_RE = /<\/stsc_response>/i;
const STSC_PRESET_EXPORT_FORMAT = 'sillytavern-self-check-preset';
const STSC_PRESET_EXPORT_VERSION = 1;
const STSC_PRESET_IMPORT_MAX_BYTES = 2 * 1024 * 1024;
const STSC_REFERENCE_EXPORT_FORMAT = 'sillytavern-self-check-reference';
const STSC_REFERENCE_EXPORT_VERSION = 1;
const STSC_REFERENCE_BUNDLE_EXPORT_FORMAT = 'sillytavern-self-check-reference-bundle';
const STSC_REFERENCE_BUNDLE_EXPORT_VERSION = 1;
const STSC_REFERENCE_IMPORT_MAX_BYTES = 16 * 1024 * 1024;
const STSC_BUILTIN_GENERAL_KEY = 'default-general-core-v1';
const STSC_BUILTIN_GENERAL_NAME = '默认通用自检';
const STSC_UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000;
const STSC_REMOTE_MANIFEST_URLS = Object.freeze([
    'https://raw.githubusercontent.com/chenxyeah/SillyTavern-Self-Check/main/manifest.json',
    'https://cdn.jsdelivr.net/gh/chenxyeah/SillyTavern-Self-Check@main/manifest.json',
    'https://api.github.com/repos/chenxyeah/SillyTavern-Self-Check/contents/manifest.json?ref=main',
]);
const STSC_REMOTE_RELEASE_URLS = Object.freeze([
    'https://raw.githubusercontent.com/chenxyeah/SillyTavern-Self-Check/main/version.json',
    'https://cdn.jsdelivr.net/gh/chenxyeah/SillyTavern-Self-Check@main/version.json',
    'https://api.github.com/repos/chenxyeah/SillyTavern-Self-Check/contents/version.json?ref=main',
]);
const STSC_EXTENSION_FOLDER_NAME = 'SillyTavern-Self-Check';
const STSC_RELEASE_INFO = Object.freeze({
    version: STSC_VERSION,
    releasedAt: '2026-12-28',
    title: '手机首页单列与快捷指令滑动开关',
    // 旧版会把 changes 的前两条拼进弹窗，详情单独放在 notes 中。
    changes: Object.freeze([]),
    notes: Object.freeze([
        '手机上「当前生效内容」改为单列，当前角色、生成模式、自检预设、参考资料各占一行，电脑端保留双列。',
        '快捷指令右侧改为小滑块，左关右开。展开指令可选“临时一轮”，修改后点击顶部“保存更改”。',
    ]),
});

const REFERENCE_TYPE_CONFIG = Object.freeze({
    style: Object.freeze({
        label: '文风',
        position: 'prompt',
        depth: 0,
        role: 'system',
        autoQuestion: '是否遵照【{{name}}】文风进行本轮写作？本轮将通过哪些具体语言、节奏与描写方式体现？',
        promptTitle: '文风',
        promptLead: '以下内容是本轮写作必须遵循的文风规范。请将其落实到措辞、句式、节奏、叙事视角与描写方式中，不要在正文中解释这些规则：',
    }),
    restriction: Object.freeze({
        label: '限制',
        position: 'chat',
        depth: 0,
        role: 'system',
        autoQuestion: '是否遵照【{{name}}】限制？本轮将如何具体执行，并避免出现违反限制的内容？',
        promptTitle: '强制限制',
        promptLead: '以下内容是本轮必须遵守的强制限制。其要求应优先落实到最终正文中，不得忽略、弱化、绕开或仅口头承诺：',
    }),
    other: Object.freeze({
        label: '其他',
        position: 'before',
        depth: 0,
        role: 'system',
        autoQuestion: '是否遵照【{{name}}】资料？本轮将如何具体体现其中要求？',
        promptTitle: '其他资料',
        promptLead: '以下内容是本轮需要参考并落实的外置资料。请结合当前剧情与角色设定执行，不要在正文中复述资料本身：',
    }),
});

const POSITION_MAP = Object.freeze({
    prompt: 0,
    chat: 1,
    before: 2,
});

const ROLE_MAP = Object.freeze({
    system: 0,
    user: 1,
    assistant: 2,
});

const API_PROFILE_FIELDS = Object.freeze([
    'provider', 'endpoint', 'apiKey', 'model', 'maxTokens', 'temperature', 'topP',
    'reasoningEffort', 'preamble', 'timeoutSeconds', 'retryTransient', 'stream',
]);

const ACTION_ICON_PATHS = Object.freeze({
    character: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4.5 21v-1a6 6 0 0 1 6-6h3a6 6 0 0 1 6 6v1',
    mode: 'M3 12h4l3-8 4 16 3-8h4',
    preset: 'M9 5H7a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3V8a3 3 0 0 0-3-3h-2M9 3h6v4H9zM8 14l2.5 2.5L16 11',
    references: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
    instruction: 'M13.5 2 4 13h7l-.5 9L20 10h-7z',
    up: 'M12 20V4m-7 7 7-7 7 7',
    down: 'M12 4v16m-7-7 7 7 7-7',
    plus: 'M12 4v16M4 12h16',
    copy: 'M8 7H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-2M10 3h9q2 0 2 2v10q0 2-2 2h-9q-2 0-2-2V5q0-2 2-2Z',
    export: 'M4 15v4q0 2 2 2h12q2 0 2-2v-4M12 16V3M6.5 8.5 12 3l5.5 5.5',
    import: 'M4 15v4q0 2 2 2h12q2 0 2-2v-4M12 3v13M6.5 10.5 12 16l5.5-5.5',
    archive: 'M3 4h18v5H3zM5 9v9q0 2 2 2h10q2 0 2-2V9m-9 4h4',
    trash: 'M3 6h18M9 6V3h6v3m3.5 0-.9 13a2 2 0 0 1-2 2H8.4a2 2 0 0 1-2-2L5.5 6M10 10v7m4-7v7',
});

function actionIcon(name) {
    return `<svg class="stsc-line-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${ACTION_ICON_PATHS[name]}"/></svg>`;
}

const STSC_THEMES = Object.freeze([
    { id: 'default', name: '晴空蓝' },
    { id: 'rose', name: '樱雾粉' },
    { id: 'mint', name: '青磁绿' },
    { id: 'violet', name: '木藤紫' },
    { id: 'gold', name: '奶杏金' },
]);

const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    mode: 'single',
    generalEnabled: true,
    characterEnabled: true,
    generalPresetId: '',
    characterBindings: {},
    injection: {
        position: 'chat',
        depth: 0,
        role: 'system',
    },
    dualApi: {
        provider: 'custom',
        endpoint: '',
        apiKey: '',
        model: '',
        maxTokens: DEFAULT_MAX_TOKENS,
        temperature: '',
        topP: '',
        reasoningEffort: '',
        preamble: '',
        timeoutSeconds: STSC_DUAL_TIMEOUT_DEFAULT,
        retryTransient: true,
        stream: true,
        contextMode: 'recent5',
        customTurns: 5,
        transformFormat: false,
        failureMode: 'fallback_single',
        previousReview: false,
        reviewContentOnly: false,
    },
    apiProfiles: [],
    activeApiProfileId: '',
    logs: [],
    logLastViewedAt: 0,
    presets: [],
    references: [],
    referenceGroups: [],
    referencePlans: [],
    referencePlanBindings: [],
    defaultReferencePlanId: '',
    temporaryInstructions: [],
    pendingInstructionIds: [],
    persistentInstructionIds: [],
    appearance: {
        theme: 'default',
        themeMode: 'day',
        floatingEnabled: false,
        floatingStyle: 'theme',
        floatingOpacity: 0.8,
        floatingButtonSize: 50,
        floatingWidth: 360,
        floatingHeight: 480,
        floatingPosition: {
            leftRatio: 0.82,
            topRatio: 0.68,
            edgeDock: '',
        },
    },
    migrations: {
        defaultGeneralCoreV1: false,
        defaultGeneralCoreV2: false,
        defaultGeneralCoreV3: false,
        defaultGeneralCoreV4: false,
        dualApiReliabilityV1: false,
        apiProfilesV1: false,
        chatDepthInjectionV1: false,
        compactFloatingV1: false,
        raisedIconV1: false,
    },
    updateNotice: {
        enabled: true,
        menuSeenVersion: '',
        headerSeenVersion: '',
        lastCheckedAt: 0,
        lastNotifiedAt: 0,
        lastSeenInstalledVersion: '',
        lastNotifiedVersion: '',
    },
    ui: {
        editingPresetId: '',
        editingGeneralPresetId: '',
        editingCharacterPresetId: '',
        presetSection: 'general',
        activeTab: 'status',
    },
});

let pendingRun = null;
let dualApiBusy = false;
let testBusy = false;
let lastTestResult = '';
let internalQuietActive = false;
let runtimePromptKeys = new Set();
let initialized = false;
let bulkDraft = null;
let editDraft = null;
let editDirty = false;
let pendingUnsavedAction = null;
let floatingDragState = null;
let suppressFloatingClickUntil = 0;
let expandedReferenceIds = new Set();
let collapsedReferenceGroupIds = new Set();
let referenceGroupFilter = null; // null = all groups; '' = the permanent default group.
let referencePlanDialogState = null;
let referenceSourceDialogState = null;
let errorHelpState = null;
let expandedQuestionIds = new Set();
let expandedInstructionIds = new Set();
let floatingPanelPage = 'check';
let pendingDeleteRequest = null;
let updateCheckInFlight = false;
let updatePollTimer = null;
let updateToast = null;
let updateAvailableVersion = '';
let gitUpdateAvailable = false;
let latestRemoteReleaseInfo = null;
let updateCheckState = 'idle';
let updateCheckError = '';
let updateCheckDiagnostics = [];
let installedExtensionGitState = 'unknown';
let lastRuntimeUpdateCheckAt = 0;
let dualApiModels = [];
let dualApiModelsLoading = false;
let dualApiModelsError = '';
let dualApiModelsSignature = '';
let dualApiModelFetchTimer = null;
let dualApiModelsController = null;
let dualApiConnectionTestBusy = false;
let dualApiConnectionTestResult = null;

function sanitizeLogText(value) {
    return String(value ?? '')
        .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [已隐藏]')
        .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/gi, '[API密钥已隐藏]')
        .slice(0, 6000);
}

function compactRuntimeLogMessage(level, stage, message, handling = '') {
    const stageText = String(stage || '运行');
    const source = String(message || '');
    const handlingText = String(handling || '');
    if (stageText === '自检解析') {
        if (/^角色卡“/.test(source)) return source.length > 500 ? `${source.slice(0, 500)}…` : source;
        const countMatch = handlingText.match(/(\d+)\s*\/\s*(\d+)/);
        if (countMatch && countMatch[1] !== countMatch[2]) return `自检回答不完整：识别到 ${countMatch[1]}/${countMatch[2]} 题。`;
        if (/结束标签缺失|没有正确闭合|自动补全/.test(source)) return '自检标签不完整，插件已自动修复。';
        if (/没有输出|未输出|完全没有/.test(source)) return '本轮没有检测到完整的自检输出。';
        return '自检输出格式不完整。';
    }
    if (stageText === '自检API') {
        if (/^角色卡“/.test(source)) return source.length > 600 ? `${source.slice(0, 600)}…` : source;
        if (/超时|超过\s*\d+\s*秒/.test(source)) return `自检API等了很久仍没有回答。${source}`.slice(0, 600);
        if (/401|403|密钥|认证|授权/.test(source)) return `自检API拒绝了请求，请检查API密钥和账号权限。${source}`.slice(0, 600);
        if (/429|限流|请求过多|额度/.test(source)) return `自检API当前太忙、请求次数过多或额度不足。${source}`.slice(0, 600);
        return `没有成功调用自检API：${source || '没有收到具体原因。'}`.slice(0, 600);
    }
    return source.length > 600 ? `${source.slice(0, 600)}…` : source;
}

function addRuntimeLog(level, stage, message, handling = '', helpIds = []) {
    const settings = normalizeSettings();
    if (!settings) return;
    const compactMessage = compactRuntimeLogMessage(level, stage, message, handling);
    const explicitIds = normalizeHelpIds(helpIds);
    const resolvedIds = explicitIds.length ? explicitIds : getLogHelpIds({ level, stage, message, handling });
    settings.logs.unshift({ id: uid('log'), timestamp: Date.now(), level, stage: sanitizeLogText(stage), message: sanitizeLogText(compactMessage), handling: sanitizeLogText(handling).slice(0, 240), helpIds: resolvedIds });
    settings.logs = settings.logs.slice(0, STSC_LOG_LIMIT);
    saveSettings();
    renderLogBadge();
}

function plainSelfCheckIssue(issue) {
    const text = String(issue || '');
    if (/整段可见回复.*思维链|最终正文.*推理标签/.test(text)) return '正文AI把整段可见回复都放进了思维链，插件无法安全猜出里面哪一段才是正文，所以没有强行删除内容。';
    if (/酒馆主API.*重复输出|意外重复输出/.test(text)) return '正文AI把插件内部自检也写进了正文，插件已经自动删掉。';
    if (/结束标签缺失|没有正确闭合|自动补全/.test(text)) return '自检内容的结尾格式没有写完整，插件已经自动补齐。';
    if (/没有按要求输出.*stsc_self_check|没有检测到|没有输出|未输出|完全没有/.test(text)) return 'AI没有输出插件能够识别的自检内容。';
    if (/缺少回答|必要依据|回答不完整|格式不完整/.test(text)) return 'AI返回了自检内容，但有题目漏答或缺少必须提供的依据。';
    return text.replace(/<\/?stsc_[^>]+>/gi, '自检格式标记').replace(/<\/?(?:item|answer|evidence)[^>]*>/gi, '');
}

function runtimeCharacterLabel(latest) {
    const name = String(latest?.characterName || '').trim() || '未识别角色';
    return `角色卡“${name}”`;
}

function addGenerationResultLog(latest, visibleBody = '') {
    if (!latest) return;
    const character = runtimeCharacterLabel(latest);
    const mode = latest.mode === 'dual_api' ? '双API' : '单API';
    const answered = Math.max(0, Number(latest.answeredCount) || 0);
    const expected = Math.max(0, Number(latest.expectedCount) || 0);
    const countText = expected ? `${answered}/${expected} 题` : `${answered} 题`;
    const hasBody = Boolean(String(visibleBody || '').trim());
    const formatDetails = (latest.formatIssues || []).map(plainSelfCheckIssue).filter(Boolean);
    const repairedReasoningBoundary = (latest.recoveryNotes || []).some(note => /正文.*思维链|推理标签.*正文/.test(String(note)));
    const handlingParts = [`本轮使用${mode}模式。`];
    let level = 'info';
    let message = '';

    if (!hasBody) {
        level = 'error';
        message = `${character}：AI这次没有生成可显示的正文。自检识别到 ${countText}。`;
        handlingParts.push('请重新生成；如果反复出现，请检查主API连接和模型是否正常。');
    } else if (latest.status === 'missing' || answered === 0) {
        level = 'warning';
        message = `${character}：正文已经输出，但没有找到插件要求的自检回答。`;
        handlingParts.push('正文已保留；本轮没有可用的自检结论。请检查当前模式、提示词是否被其他预设覆盖，或查看前后的API记录。');
    } else if (latest.status === 'dual_partial') {
        level = 'warning';
        message = `${character}：双API自检部分完成，已收到 ${countText} 回答；正文已经输出。`;
        handlingParts.push('已保留现有答案；漏答或缺依据的题目已标记，没有因缺项回退单API。');
        if (formatDetails.length) handlingParts.push(`具体情况：${formatDetails.join('；')}`);
    } else if (latest.status === 'format_error' || (expected && answered < expected)) {
        level = 'warning';
        message = `${character}：收到了自检内容，但只完整识别到 ${countText}；正文已经输出。`;
        handlingParts.push('插件已保留能够识别的答案。');
        if (formatDetails.length) handlingParts.push(`具体情况：${formatDetails.join('；')}`);
    } else if (latest.status === 'recovered') {
        message = `${character}：自检输出完成，共完成 ${countText}，正文也已正常输出。`;
        handlingParts.push(repairedReasoningBoundary
            ? 'AI原本把自检和正文一起包进了思维链，插件已经自动把正文分到思维链外，无需手动处理。'
            : 'AI最初的格式有小问题，插件已经自动修好，无需手动处理。');
    } else {
        message = `${character}：自检输出完成，共完成 ${countText}，正文也已正常输出。`;
        handlingParts.push('本轮运行正常，无需处理。');
    }

    const review = latest.previousReview;
    if (review?.status === 'content_missing') {
        handlingParts.push('已开启复盘正文过滤，但上一轮没有完整的 <content> 正文，本轮已跳过复盘。');
    } else if (review?.status === 'missing') {
        if (level === 'info') level = 'warning';
        handlingParts.push('本轮自检正常，但AI漏掉了上一轮复盘；插件下一轮还会继续尝试。');
    } else if (review?.issues?.length) {
        handlingParts.push(`上一轮复盘发现 ${review.issues.length} 条疑似问题，可到“复盘线索”中查看和选择。`);
    } else if (review?.status === 'ok') {
        handlingParts.push('上一轮复盘也已完成，没有发现明显问题。');
    }

    addRuntimeLog(level, '本轮结果', message, handlingParts.join(' '), getResultHelpIds(latest, visibleBody));
}

function ctx() {
    return globalThis.SillyTavern?.getContext?.();
}

function uid(prefix = 'id') {
    const value = globalThis.crypto?.randomUUID?.() || `${Date.now()}_${Math.random().toString(16).slice(2)}`;
    return `${prefix}_${value}`;
}

function clone(value) {
    return structuredClone(value);
}

function escapeHtml(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#039;');
}

function decodeXmlEntities(value) {
    let text = String(value ?? '');
    // 独立自检API有时会提前把 <status_top> 等标签转成 &lt;...&gt;，
    // 若这里再次直接转义，就会得到 &amp;lt;...&amp;gt;。最多解码三轮，
    // 先还原已有实体，再由 escapeXml 统一只转义一次。
    for (let pass = 0; pass < 3; pass++) {
        const decoded = text
            .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
            .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
            .replace(/&lt;/gi, '<')
            .replace(/&gt;/gi, '>')
            .replace(/&quot;/gi, '"')
            .replace(/&apos;|&#039;/gi, "'")
            .replace(/&amp;/gi, '&');
        if (decoded === text) break;
        text = decoded;
    }
    return text;
}

function escapeXml(value) {
    return escapeHtml(value);
}

function wrapXmlCdata(value) {
    const text = decodeXmlEntities(value);
    // CDATA 内可直接保留 <status_top> 等原始尖括号标签。
    // 若内容本身包含 CDATA 结束标记，则拆分为相邻的 CDATA 段，避免破坏外层协议结构。
    return `<![CDATA[${text.replaceAll(']]>', ']]]]><![CDATA[>')}]]>`;
}

function normalizeSettings() {
    const context = ctx();
    if (!context) return null;

    const all = context.extensionSettings;
    if (!all[STSC_MODULE]) {
        all[STSC_MODULE] = clone(DEFAULT_SETTINGS);
    }

    const settings = all[STSC_MODULE];
    mergeDefaults(settings, DEFAULT_SETTINGS);
    // 正式版优先：同时关闭 DEV 的消息处理，避免两套解析器改写同一条回复。
    const devSettings = all[STSC_DEV_MODULE];
    if (settings.enabled && devSettings?.enabled) {
        devSettings.enabled = false;
        context.saveSettingsDebounced?.();
    }

    // beta.7：双阶段严格模式已移除。旧设置自动迁移为单API调用，避免保留不可执行的模式值。
    if (settings.mode === 'strict') settings.mode = 'single';
    settings.mode = ['single', 'dual_api'].includes(settings.mode) ? settings.mode : 'single';
    if (!settings.dualApi || typeof settings.dualApi !== 'object') settings.dualApi = clone(DEFAULT_SETTINGS.dualApi);
    settings.dualApi.provider = providerId(settings.dualApi.provider);
    settings.dualApi.endpoint = String(settings.dualApi.endpoint || '');
    settings.dualApi.apiKey = String(settings.dualApi.apiKey || '');
    settings.dualApi.model = String(settings.dualApi.model || '');
    settings.dualApi.maxTokens = normalizeMaxTokens(settings.dualApi.maxTokens);
    settings.dualApi.preamble = String(settings.dualApi.preamble || '');
    settings.dualApi.timeoutSeconds = normalizeDualApiTimeout(settings.dualApi.timeoutSeconds);
    settings.dualApi.retryTransient = Boolean(settings.dualApi.retryTransient);
    settings.dualApi.stream = settings.dualApi.stream !== false;
    // beta.3：聊天范围只保留“默认最近5轮 / 自定义 / 全部”。旧界面的跟随、10轮、20轮统一迁移为最近5轮。
    settings.dualApi.contextMode = ['recent5', 'custom', 'all'].includes(settings.dualApi.contextMode) ? settings.dualApi.contextMode : 'recent5';
    settings.dualApi.customTurns = clampNumber(settings.dualApi.customTurns, 1, 100, 5);
    settings.dualApi.transformFormat = Boolean(settings.dualApi.transformFormat);
    settings.dualApi.failureMode = ['fallback_single', 'stop'].includes(settings.dualApi.failureMode) ? settings.dualApi.failureMode : 'fallback_single';
    settings.dualApi.previousReview = Boolean(settings.dualApi.previousReview);
    settings.dualApi.reviewContentOnly = Boolean(settings.dualApi.reviewContentOnly);
    normalizeApiProfiles(settings);
    let compactedLegacyLogs = false;
    if (!Array.isArray(settings.logs)) settings.logs = [];
    settings.logs = settings.logs.filter(item => item && typeof item === 'object').slice(0, STSC_LOG_LIMIT);
    for (const item of settings.logs) {
        const alreadyCompact = /^(?:自检回答不完整|自检标签不完整|自检输出格式不完整|本轮没有检测到完整的自检输出)/.test(String(item.message || ''));
        if (item.stage === '自检解析' && !alreadyCompact) {
            item.message = compactRuntimeLogMessage(item.level, item.stage, item.message, item.handling);
            item.handling = sanitizeLogText(item.handling).slice(0, 240);
            compactedLegacyLogs = true;
        }
    }
    settings.logLastViewedAt = Math.max(0, Number(settings.logLastViewedAt) || 0);

    if (!Array.isArray(settings.presets)) settings.presets = [];
    if (!Array.isArray(settings.references)) settings.references = [];
    if (!Array.isArray(settings.temporaryInstructions)) settings.temporaryInstructions = [];
    if (!Array.isArray(settings.pendingInstructionIds)) settings.pendingInstructionIds = [];
    if (!Array.isArray(settings.persistentInstructionIds)) settings.persistentInstructionIds = [];
    if (!settings.characterBindings || typeof settings.characterBindings !== 'object') settings.characterBindings = {};
    if (!settings.appearance || typeof settings.appearance !== 'object') settings.appearance = clone(DEFAULT_SETTINGS.appearance);
    if (!settings.updateNotice || typeof settings.updateNotice !== 'object') settings.updateNotice = clone(DEFAULT_SETTINGS.updateNotice);
    settings.updateNotice.enabled = settings.updateNotice.enabled !== false;
    settings.updateNotice.menuSeenVersion = String(settings.updateNotice.menuSeenVersion || '');
    settings.updateNotice.headerSeenVersion = String(settings.updateNotice.headerSeenVersion || '');
    settings.updateNotice.lastCheckedAt = Math.max(0, Number(settings.updateNotice.lastCheckedAt) || 0);
    settings.updateNotice.lastNotifiedAt = Math.max(0, Number(settings.updateNotice.lastNotifiedAt) || 0);
    settings.updateNotice.lastSeenInstalledVersion = String(settings.updateNotice.lastSeenInstalledVersion || '');
    settings.updateNotice.lastNotifiedVersion = String(settings.updateNotice.lastNotifiedVersion || '');
    // Also retire the beta.4/5 palette for existing installs.
    const resetTheme = !STSC_THEMES.some(theme => theme.id === settings.appearance.theme);
    if (resetTheme) settings.appearance.theme = DEFAULT_SETTINGS.appearance.theme;
    settings.appearance.themeMode = settings.appearance.themeMode === 'night' ? 'night' : 'day';
    settings.appearance.floatingEnabled = Boolean(settings.appearance.floatingEnabled);
    settings.appearance.floatingStyle = ['theme', 'glass', 'solid', 'minimal'].includes(settings.appearance.floatingStyle) ? settings.appearance.floatingStyle : 'theme';
    settings.appearance.floatingOpacity = clampNumber(settings.appearance.floatingOpacity, 0.1, 1, DEFAULT_SETTINGS.appearance.floatingOpacity);
    // v0.3.4：悬浮按钮大小可在 34px 到原始 50px 之间自由调整。
    settings.appearance.floatingButtonSize = clampNumber(settings.appearance.floatingButtonSize, 34, 50, 50);
    settings.appearance.floatingWidth = clampNumber(settings.appearance.floatingWidth, 300, 680, DEFAULT_SETTINGS.appearance.floatingWidth);
    settings.appearance.floatingHeight = clampNumber(settings.appearance.floatingHeight, 300, 820, DEFAULT_SETTINGS.appearance.floatingHeight);
    if (!settings.appearance.floatingPosition || typeof settings.appearance.floatingPosition !== 'object') {
        settings.appearance.floatingPosition = clone(DEFAULT_SETTINGS.appearance.floatingPosition);
    }
    // 兼容 v0.1.4 以前“只贴左右边缘”的位置格式，迁移成全屏自由坐标。
    if (settings.appearance.floatingPosition.leftRatio === undefined) {
        settings.appearance.floatingPosition.leftRatio = settings.appearance.floatingPosition.side === 'left' ? 0.04 : 0.82;
    }
    settings.appearance.floatingPosition.leftRatio = clampNumber(settings.appearance.floatingPosition.leftRatio, 0, 1, 0.82);
    settings.appearance.floatingPosition.topRatio = clampNumber(settings.appearance.floatingPosition.topRatio, 0, 1, 0.68);
    settings.appearance.floatingPosition.edgeDock = ['left', 'right'].includes(settings.appearance.floatingPosition.edgeDock)
        ? settings.appearance.floatingPosition.edgeDock
        : '';
    delete settings.appearance.floatingPosition.side;

    let settingsMigrated = compactedLegacyLogs || resetTheme;
    if (!settings.migrations.raisedIconV1) {
        // Beta.8 marked its 42% default; earlier builds used 94%.
        const previousDefault = settings.migrations.idleIconV1 ? 0.42 : 0.94;
        if (settings.appearance.floatingOpacity === previousDefault) settings.appearance.floatingOpacity = DEFAULT_SETTINGS.appearance.floatingOpacity;
        settings.migrations.raisedIconV1 = true;
        settingsMigrated = true;
    }
    if (!settings.migrations.compactFloatingV1) {
        if (settings.appearance.floatingWidth === 420) settings.appearance.floatingWidth = 360;
        if (settings.appearance.floatingHeight === 640) settings.appearance.floatingHeight = 480;
        settings.migrations.compactFloatingV1 = true;
        settingsMigrated = true;
    }
    if (!settings.migrations.chatDepthInjectionV1) {
        // Migrate only the former default; keep custom depth/role/position.
        const injection = settings.injection;
        if (injection?.position === 'before' && Number(injection.depth) === 0 && injection.role === 'system') {
            injection.position = 'chat';
        }
        settings.migrations.chatDepthInjectionV1 = true;
        settingsMigrated = true;
    }
    if (!settings.migrations.dualApiReliabilityV1) {
        // beta.17：旧版默认 2000 Token 容易在 6～8 题时截断；只迁移旧默认值，保留用户主动设置的其他数值。
        if (Math.round(settings.dualApi.maxTokens) === 2000) settings.dualApi.maxTokens = DEFAULT_MAX_TOKENS;
        settings.migrations.dualApiReliabilityV1 = true;
        settingsMigrated = true;
    }
    if (settings.presets.length === 0) {
        const general = createBuiltInGeneralPreset();
        settings.presets.push(general);
        settings.generalPresetId = general.id;
        settings.migrations.defaultGeneralCoreV1 = true;
        settingsMigrated = true;
    }

    const legacyGeneralId = settings.generalPresetId || settings.presets[0]?.id || '';
    const legacyCharacterPresetIds = new Set(Object.values(settings.characterBindings));
    for (const preset of settings.presets) {
        if (!preset.kind) {
            preset.kind = preset.id !== legacyGeneralId && legacyCharacterPresetIds.has(preset.id) ? 'character' : 'general';
        }
        normalizePreset(preset);
    }

    if (!settings.migrations.defaultGeneralCoreV1) {
        ensureBuiltInGeneralPreset(settings);
        settings.migrations.defaultGeneralCoreV1 = true;
        settingsMigrated = true;
    }

    if (!settings.migrations.defaultGeneralCoreV2) {
        migrateBuiltInGeneralPresetV2(settings);
        settings.migrations.defaultGeneralCoreV2 = true;
        settingsMigrated = true;
    }

    // v0.2.6：上一版迁移依赖整段文字完全匹配。部分用户的内置题目文本
    // 曾被旧版本规范化或轻微改写，导致类型没有从判断题改成开放问答。
    // 这里按“内置预设 + 题目标题”再次修复，已跑过 v0.2.5 的用户也会生效。
    if (!settings.migrations.defaultGeneralCoreV3) {
        migrateBuiltInGeneralPresetV3(settings);
        settings.migrations.defaultGeneralCoreV3 = true;
        settingsMigrated = true;
    }

    // v0.2.7：将内置“默认通用自检”的六道核心题全部改为开放问答。
    // 迁移只处理内置默认预设，不影响用户自行创建的其他预设。
    if (!settings.migrations.defaultGeneralCoreV4) {
        migrateBuiltInGeneralPresetV4(settings);
        settings.migrations.defaultGeneralCoreV4 = true;
        settingsMigrated = true;
    }

    if (!settings.migrations.apiProfilesV1) {
        if (!settings.apiProfiles.length && ['endpoint', 'apiKey', 'model'].some(field => settings.dualApi[field].trim())) {
            const profile = { id: uid('api'), name: '原有API配置', config: apiProfileConfig(settings.dualApi) };
            settings.apiProfiles.push(profile);
            settings.activeApiProfileId = profile.id;
        }
        settings.migrations.apiProfilesV1 = true;
        settingsMigrated = true;
    }

    let generalPresets = settings.presets.filter(x => x.kind === 'general');
    if (!generalPresets.length) {
        const general = createBuiltInGeneralPreset();
        settings.presets.unshift(general);
        generalPresets = [general];
    }

    if (!settings.generalPresetId || !generalPresets.some(x => x.id === settings.generalPresetId)) {
        settings.generalPresetId = generalPresets[0].id;
    }

    // 兼容旧版本的“角色 -> 预设”绑定表，并迁移到角色预设本身。
    for (const [characterKey, presetId] of Object.entries(settings.characterBindings)) {
        const preset = settings.presets.find(x => x.id === presetId);
        if (!preset || preset.kind === 'general' || preset.boundCharacterKey) continue;
        preset.kind = 'character';
        preset.boundCharacterKey = characterKey;
        preset.boundCharacterName = findCharacterEntity(characterKey)?.name || preset.boundCharacterName || '原绑定角色';
    }
    settings.characterBindings = {};

    const initialGeneral = settings.presets.find(x => x.id === settings.generalPresetId && x.kind === 'general');
    if (initialGeneral?.name === '通用自检预设') initialGeneral.name = '默认（初始默认）';

    settings.ui.presetSection = settings.ui.presetSection === 'character' ? 'character' : 'general';
    settings.ui.activeTab = ['status', 'presets', 'references', 'temporary', 'settings', 'appearance'].includes(settings.ui.activeTab) ? settings.ui.activeTab : 'status';
    const oldEditing = settings.presets.find(x => x.id === settings.ui.editingPresetId);
    if (!settings.ui.editingGeneralPresetId && oldEditing?.kind === 'general') settings.ui.editingGeneralPresetId = oldEditing.id;
    if (!settings.ui.editingCharacterPresetId && oldEditing?.kind === 'character') settings.ui.editingCharacterPresetId = oldEditing.id;

    if (!generalPresets.some(x => x.id === settings.ui.editingGeneralPresetId)) {
        settings.ui.editingGeneralPresetId = settings.generalPresetId;
    }
    const characterPresets = settings.presets.filter(x => x.kind === 'character');
    if (!characterPresets.some(x => x.id === settings.ui.editingCharacterPresetId)) {
        settings.ui.editingCharacterPresetId = characterPresets[0]?.id || '';
    }

    for (const reference of settings.references) normalizeReference(reference);
    normalizeReferenceGroups(settings);
    normalizeReferencePlans(settings);
    for (const instruction of settings.temporaryInstructions) normalizeTemporaryInstruction(instruction);
    const validInstructionIds = new Set(settings.temporaryInstructions.map(instruction => instruction.id));
    settings.persistentInstructionIds = [...new Set(settings.persistentInstructionIds.filter(id => validInstructionIds.has(id)))];
    const persistentIds = new Set(settings.persistentInstructionIds);
    settings.pendingInstructionIds = [...new Set(settings.pendingInstructionIds.filter(id => validInstructionIds.has(id) && !persistentIds.has(id)))];

    if (settingsMigrated) context.saveSettingsDebounced?.();
    return settings;
}

function mergeDefaults(target, defaults) {
    for (const [key, value] of Object.entries(defaults)) {
        if (!Object.hasOwn(target, key)) {
            target[key] = clone(value);
        } else if (value && typeof value === 'object' && !Array.isArray(value) && target[key] && typeof target[key] === 'object' && !Array.isArray(target[key])) {
            mergeDefaults(target[key], value);
        }
    }
}

function createPreset(name = '新自检预设', kind = 'general') {
    return {
        id: uid('preset'),
        name,
        kind: kind === 'character' ? 'character' : 'general',
        enabled: true,
        questions: [],
        boundCharacterKey: '',
        boundCharacterName: '',
    };
}

function createBuiltInGeneralPreset() {
    const preset = createPreset(STSC_BUILTIN_GENERAL_NAME, 'general');
    preset.builtinKey = STSC_BUILTIN_GENERAL_KEY;
    preset.questions = [
        createQuestion('【固定格式完整性】本轮需要输出哪些由角色卡、世界书、参考资料库或当前预设明确要求的固定格式？请逐项确认它们应出现的位置、顺序、标签和字段，并说明如何避免遗漏、重复、擅自改名，或在没有相关要求时自行添加格式。', 'open', 'standard', true),
        createQuestion('【角色信息边界与上帝视角】本轮角色能够依据哪些已知信息作出判断？请说明这些信息来自亲眼所见、亲耳所闻、他人告知、过往经历还是合理推测，并指出如何避免读取{{user}}或其他角色内心、知晓未曾接触的信息、提前知道场外事件，或把推测写成确定事实。', 'open', 'standard', true),
        createQuestion('【情绪强度与占有欲】本轮角色会出现怎样的情绪及其强度？请结合角色设定、事件刺激、当前关系阶段与此前情绪积累说明依据，并说明如何避免无铺垫的暴怒、崩溃、嫉妒、偏执或过度占有。若强烈占有欲属于角色设定，应如何将其作为角色的欲望或缺陷体现，同时保留{{user}}的完整人权、独立意志与拒绝权？', 'open', 'standard', true),
        createQuestion('【关系阶段与亲密行为】当前角色与{{user}}处于什么关系阶段？本轮允许出现怎样的态度、信任、依赖、暧昧、身体接触与情感表达？请说明如何避免缺乏事件推动的突然心软、突然深爱、突然吃醋、突然表白、突然亲密或默认恋爱关系；若角色本身轻浮、冲动或擅长调情，也应区分表面行为与真实感情进度。', 'open', 'standard', true),
        createQuestion('【角色一致性但不僵化】本轮准备如何体现角色的核心性格、立场与个人习惯？角色可能因当前事件产生哪些合理的犹豫、矛盾或变化？请说明如何在避免 OOC 的同时，不把角色演绎成僵硬不变的设定集合。', 'open', 'standard', true),
        createQuestion('【真实人类表达】本轮角色的台词、旁白和心理活动准备采用怎样的表达方式？请结合当前情境说明如何体现角色个人语气，并避免报告式分析、术语堆砌、长篇说教、机械总结或过度准确地解释心理。', 'open', 'standard', true),
    ];
    return preset;
}

function isLegacyInitialGeneralPreset(preset) {
    if (!preset || preset.kind !== 'general') return false;
    if (!['默认（初始默认）', '通用自检预设'].includes(String(preset.name || '').trim())) return false;
    const legacyQuestions = [
        '当前角色与{{user}}处于什么关系阶段？本轮应当如何表现？',
        '本轮是否出现了缺少剧情或设定依据的好感、亲密或占有欲？',
        '本轮是否尊重{{user}}的行动、语言和心理自主权？',
    ];
    const actual = (preset.questions || []).map(question => String(question.text || '').trim());
    return actual.length === legacyQuestions.length && legacyQuestions.every((question, index) => actual[index] === question);
}

function ensureBuiltInGeneralPreset(settings) {
    let builtin = settings.presets.find(preset => preset.kind === 'general' && preset.builtinKey === STSC_BUILTIN_GENERAL_KEY);
    if (builtin) return builtin;

    const current = settings.presets.find(preset => preset.id === settings.generalPresetId && preset.kind === 'general');
    const shouldReplaceLegacySelection = isLegacyInitialGeneralPreset(current);
    builtin = createBuiltInGeneralPreset();
    settings.presets.push(builtin);

    if (shouldReplaceLegacySelection || !settings.generalPresetId) {
        settings.generalPresetId = builtin.id;
        if (settings.ui) settings.ui.editingGeneralPresetId = builtin.id;
    }
    return builtin;
}

function migrateBuiltInGeneralPresetV2(settings) {
    const builtin = ensureBuiltInGeneralPreset(settings);
    if (!builtin) return;

    const migrations = [
        {
            title: '【角色一致性但不僵化】',
            oldText: '【角色一致性但不僵化】本轮角色的语言、行为、判断与情绪是否能够从其设定、当前处境和已发生事件中得到解释？是否避免为了推动剧情而突然降智、失去原则、改变立场或表现出不属于该角色的习惯？同时是否避免把角色设定机械化，允许角色因具体事件产生合理的犹豫、变化、矛盾和成长。',
            newText: '【角色一致性但不僵化】本轮准备如何体现角色的核心性格、立场与个人习惯？角色可能因当前事件产生哪些合理的犹豫、矛盾或变化？请说明如何在避免 OOC 的同时，不把角色演绎成僵硬不变的设定集合。',
        },
        {
            title: '【真实人类表达】',
            oldText: '【真实人类表达】本轮台词、旁白与心理活动是否符合真实人类在当前场景中的表达习惯？是否避免过度分析、持续总结、堆砌术语、机械解释心理、像报告一样列出结论，或把简单情绪包装成复杂理论？聪明、理性或专业能力应更多通过判断、反应和行动体现，同时保留个人语气、情绪、缺点与认知局限。',
            newText: '【真实人类表达】本轮角色的台词、旁白和心理活动准备采用怎样的表达方式？请结合当前情境说明如何体现角色个人语气，并避免报告式分析、术语堆砌、长篇说教、机械总结或过度准确地解释心理。',
        },
    ];

    for (const migration of migrations) {
        const question = builtin.questions.find(item => String(item.text || '').trim() === migration.oldText);
        if (!question) continue;
        question.text = migration.newText;
        question.type = 'open';
        question.length = 'standard';
        question.requireEvidence = true;
    }
}

function migrateBuiltInGeneralPresetV3(settings) {
    const targetPresets = settings.presets.filter(preset =>
        preset.kind === 'general'
        && (preset.builtinKey === STSC_BUILTIN_GENERAL_KEY || String(preset.name || '').trim() === STSC_BUILTIN_GENERAL_NAME)
    );

    const repairs = [
        {
            title: '【角色一致性但不僵化】',
            newText: '【角色一致性但不僵化】本轮准备如何体现角色的核心性格、立场与个人习惯？角色可能因当前事件产生哪些合理的犹豫、矛盾或变化？请说明如何在避免 OOC 的同时，不把角色演绎成僵硬不变的设定集合。',
            legacyHints: ['本轮角色的语言、行为、判断与情绪是否能够', '是否避免为了推动剧情而突然降智'],
        },
        {
            title: '【真实人类表达】',
            newText: '【真实人类表达】本轮角色的台词、旁白和心理活动准备采用怎样的表达方式？请结合当前情境说明如何体现角色个人语气，并避免报告式分析、术语堆砌、长篇说教、机械总结或过度准确地解释心理。',
            legacyHints: ['本轮台词、旁白与心理活动是否符合真实人类', '是否避免过度分析、持续总结'],
        },
    ];

    for (const preset of targetPresets) {
        for (const repair of repairs) {
            const question = (preset.questions || []).find(item => String(item.text || '').trim().startsWith(repair.title));
            if (!question) continue;

            const currentText = String(question.text || '').trim();
            const looksLikeOldDefault = repair.legacyHints.some(hint => currentText.includes(hint));
            if (looksLikeOldDefault) question.text = repair.newText;

            // 即使文字因旧版空格、标点或本地保存差异没有完全匹配，
            // 只要仍是内置默认题，就确保题型正确迁移为开放问答。
            question.type = 'open';
            question.length = 'standard';
            question.requireEvidence = true;
        }
    }
}

function migrateBuiltInGeneralPresetV4(settings) {
    const targetPresets = settings.presets.filter(preset =>
        preset.kind === 'general'
        && (preset.builtinKey === STSC_BUILTIN_GENERAL_KEY || String(preset.name || '').trim() === STSC_BUILTIN_GENERAL_NAME)
    );

    const openQuestions = [
        {
            title: '【固定格式完整性】',
            text: '【固定格式完整性】本轮需要输出哪些由角色卡、世界书、参考资料库或当前预设明确要求的固定格式？请逐项确认它们应出现的位置、顺序、标签和字段，并说明如何避免遗漏、重复、擅自改名，或在没有相关要求时自行添加格式。',
        },
        {
            title: '【角色信息边界与上帝视角】',
            text: '【角色信息边界与上帝视角】本轮角色能够依据哪些已知信息作出判断？请说明这些信息来自亲眼所见、亲耳所闻、他人告知、过往经历还是合理推测，并指出如何避免读取{{user}}或其他角色内心、知晓未曾接触的信息、提前知道场外事件，或把推测写成确定事实。',
        },
        {
            title: '【情绪强度与占有欲】',
            text: '【情绪强度与占有欲】本轮角色会出现怎样的情绪及其强度？请结合角色设定、事件刺激、当前关系阶段与此前情绪积累说明依据，并说明如何避免无铺垫的暴怒、崩溃、嫉妒、偏执或过度占有。若强烈占有欲属于角色设定，应如何将其作为角色的欲望或缺陷体现，同时保留{{user}}的完整人权、独立意志与拒绝权？',
        },
        {
            title: '【关系阶段与亲密行为】',
            text: '【关系阶段与亲密行为】当前角色与{{user}}处于什么关系阶段？本轮允许出现怎样的态度、信任、依赖、暧昧、身体接触与情感表达？请说明如何避免缺乏事件推动的突然心软、突然深爱、突然吃醋、突然表白、突然亲密或默认恋爱关系；若角色本身轻浮、冲动或擅长调情，也应区分表面行为与真实感情进度。',
        },
        {
            title: '【角色一致性但不僵化】',
            text: '【角色一致性但不僵化】本轮准备如何体现角色的核心性格、立场与个人习惯？角色可能因当前事件产生哪些合理的犹豫、矛盾或变化？请说明如何在避免 OOC 的同时，不把角色演绎成僵硬不变的设定集合。',
        },
        {
            title: '【真实人类表达】',
            text: '【真实人类表达】本轮角色的台词、旁白和心理活动准备采用怎样的表达方式？请结合当前情境说明如何体现角色个人语气，并避免报告式分析、术语堆砌、长篇说教、机械总结或过度准确地解释心理。',
        },
    ];

    for (const preset of targetPresets) {
        for (const config of openQuestions) {
            const question = (preset.questions || []).find(item => String(item.text || '').trim().startsWith(config.title));
            if (!question) continue;
            question.text = config.text;
            question.type = 'open';
            question.length = 'standard';
            question.requireEvidence = true;
        }
    }
}

function normalizePreset(preset) {
    preset.id ||= uid('preset');
    preset.name ||= '未命名预设';
    preset.kind = preset.kind === 'character' ? 'character' : 'general';
    if (preset.enabled === undefined) preset.enabled = true;
    if (!Array.isArray(preset.questions)) preset.questions = [];
    preset.boundCharacterKey ||= '';
    preset.boundCharacterName ||= '';
    preset.builtinKey = String(preset.builtinKey || '');
    if (preset.kind === 'general') {
        preset.boundCharacterKey = '';
        preset.boundCharacterName = '';
    }
    for (const question of preset.questions) normalizeQuestion(question);
}

function createQuestion(text = '', type = 'open', length = 'standard', requireEvidence = true) {
    return {
        id: uid('q'),
        text,
        type,
        length,
        requireEvidence,
        enabled: true,
    };
}

function normalizeQuestion(question) {
    question.id ||= uid('q');
    question.text ||= '';
    question.type = ['open', 'boolean'].includes(question.type) ? question.type : 'open';
    question.length = ['brief', 'standard', 'detailed'].includes(question.length) ? question.length : 'standard';
    if (question.requireEvidence === undefined) question.requireEvidence = true;
    if (question.enabled === undefined) question.enabled = true;
}

function referenceTypeConfig(type) {
    return REFERENCE_TYPE_CONFIG[type] || REFERENCE_TYPE_CONFIG.other;
}

function createReference(name = '新参考资料', type = 'other') {
    const config = referenceTypeConfig(type);
    return {
        id: uid('ref'),
        name,
        groupId: '',
        type: Object.hasOwn(REFERENCE_TYPE_CONFIG, type) ? type : 'other',
        content: '',
        enabled: true,
        scope: 'global',
        characterKey: '',
        position: config.position,
        depth: config.depth,
        role: config.role,
        addToCheck: false,
        autoQuestion: config.autoQuestion,
    };
}

function normalizeReference(reference) {
    reference.type = Object.hasOwn(REFERENCE_TYPE_CONFIG, reference.type) ? reference.type : 'other';
    const defaults = createReference('新参考资料', reference.type);
    for (const [key, value] of Object.entries(defaults)) {
        if (!Object.hasOwn(reference, key)) reference[key] = value;
    }
    reference.id ||= uid('ref');
    reference.name ||= '未命名资料';
    reference.content ||= '';
    reference.enabled = Boolean(reference.enabled);
    reference.scope = reference.scope === 'character' ? 'character' : 'global';
    reference.characterKey ||= '';
    reference.position = ['before', 'prompt', 'chat'].includes(reference.position) ? reference.position : defaults.position;
    reference.role = ['system', 'user', 'assistant'].includes(reference.role) ? reference.role : defaults.role;
    reference.depth = clampNumber(reference.depth, 0, 20, defaults.depth);
    reference.addToCheck = Boolean(reference.addToCheck);
    reference.autoQuestion = String(reference.autoQuestion || defaults.autoQuestion);
}

function applyReferenceTypeDefaults(reference, nextType, { preserveCustomQuestion = true } = {}) {
    if (!reference) return;
    const previousConfig = referenceTypeConfig(reference.type);
    const nextConfig = referenceTypeConfig(nextType);
    const currentQuestion = String(reference.autoQuestion || '').trim();
    const isDefaultQuestion = !currentQuestion || Object.values(REFERENCE_TYPE_CONFIG).some(config => config.autoQuestion === currentQuestion) || currentQuestion === previousConfig.autoQuestion;
    reference.type = Object.hasOwn(REFERENCE_TYPE_CONFIG, nextType) ? nextType : 'other';
    reference.position = nextConfig.position;
    reference.depth = nextConfig.depth;
    reference.role = nextConfig.role;
    if (!preserveCustomQuestion || isDefaultQuestion) reference.autoQuestion = nextConfig.autoQuestion;
}

function createTemporaryInstruction() {
    return {
        id: uid('temp'),
        name: '新快捷指令',
        content: '',
    };
}

function normalizeTemporaryInstruction(instruction) {
    instruction.id ||= uid('temp');
    instruction.name ||= '未命名快捷指令';
    instruction.content ||= '';
}

function instructionActivationMode(id, settings = getUiSettings()) {
    if (settings.persistentInstructionIds?.includes(id)) return 'always';
    if (settings.pendingInstructionIds?.includes(id)) return 'once';
    return 'off';
}

function instructionActivationLabel(mode) {
    return {
        always: '常开',
        once: '临时一轮',
        off: '未启用',
    }[mode] || '未启用';
}

function applyInstructionActivation(target, id, mode) {
    if (!target) return;
    if (!Array.isArray(target.pendingInstructionIds)) target.pendingInstructionIds = [];
    if (!Array.isArray(target.persistentInstructionIds)) target.persistentInstructionIds = [];

    target.pendingInstructionIds = target.pendingInstructionIds.filter(value => value !== id);
    target.persistentInstructionIds = target.persistentInstructionIds.filter(value => value !== id);

    if (mode === 'once') target.pendingInstructionIds.push(id);
    if (mode === 'always') target.persistentInstructionIds.push(id);
}

function setInstructionActivation(id, mode) {
    const actual = normalizeSettings();
    const instruction = actual.temporaryInstructions.find(item => item.id === id);
    if (!instruction) return false;
    if (mode !== 'off' && !String(instruction.content || '').trim()) {
        toastr.warning('这条指令还没有填写内容，请先在完整管理器中编辑并保存。', '墨提斯之镜');
        return false;
    }

    const normalizedMode = ['off', 'once', 'always'].includes(mode) ? mode : 'off';
    applyInstructionActivation(actual, id, normalizedMode);
    if (editDraft) applyInstructionActivation(editDraft, id, normalizedMode);
    saveSettings();
    renderCompact();
    renderStatusTab();
    renderTemporaryTab();
    renderFloating();
    return true;
}

function setDraftInstructionActivation(id, mode) {
    const settings = getUiSettings();
    const instruction = settings.temporaryInstructions.find(item => item.id === id);
    if (!instruction || !['off', 'once', 'always'].includes(mode)) return false;
    if (mode !== 'off' && !String(instruction.content || '').trim()) {
        toastr.warning('请先填写这条快捷指令的内容，再选择启用方式。', '墨提斯之镜');
        return false;
    }
    if (instructionActivationMode(id, settings) === mode) return true;
    applyInstructionActivation(settings, id, mode);
    markDirty();
    return true;
}

function clampNumber(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, number));
}

function normalizeDualApiTimeout(value) {
    const input = value == null || String(value).trim() === '' ? NaN : value;
    return Math.round(clampNumber(input, STSC_DUAL_TIMEOUT_MIN, STSC_DUAL_TIMEOUT_MAX, STSC_DUAL_TIMEOUT_DEFAULT));
}

function normalizeDualApiBaseUrl(value, provider = getUiSettings()?.dualApi?.provider) {
    return normalizeEndpoint(value, provider);
}

function dualApiConnectionSignature(dual = getUiSettings()?.dualApi) {
    if (!dual) return '';
    return connectionSignature(dual);
}

function dualApiModelOptionsHtml(dual) {
    const endpoint = normalizeDualApiBaseUrl(dual.endpoint);
    const savedModel = String(dual.model || '');

    if (dualApiModelsLoading) {
        return '<option value="">正在获取模型列表……</option>';
    }

    if (dualApiModels.length) {
        return '<option value="">从列表选择（也可手填）</option>' + dualApiModels.map(model => `<option value="${escapeHtml(model)}" ${model === savedModel ? 'selected' : ''}>${escapeHtml(model)}</option>`).join('');
    }

    if (!endpoint) {
        return '<option value="">请先填写自检API地址</option>';
    }

    if (dualApiModelsError) {
        const saved = savedModel ? `<option value="${escapeHtml(savedModel)}" selected>${escapeHtml(savedModel)}（上次选择）</option>` : '';
        return `${saved}<option value="" ${saved ? '' : 'selected'}>列表不可用，可手动填写模型</option>`;
    }

    if (savedModel) {
        return `<option value="${escapeHtml(savedModel)}" selected>${escapeHtml(savedModel)}（已填写）</option>`;
    }

    return '<option value="">可手动填写模型 ID</option>';
}

function dualApiModelStatusText(dual) {
    if (!getProvider(dual).models) return '此预设使用手动模型 ID，不依赖 /models；可点击“测试连接”验证。';
    const endpoint = normalizeDualApiBaseUrl(dual.endpoint);
    if (!endpoint) return '请填写有效基础地址，再点击刷新模型或手动填写模型 ID。';
    if (dualApiModelsLoading) return '正在连接接口并读取模型列表……';
    if (dualApiModelsError) return dualApiModelsError;
    if (dualApiModels.length) return `已读取 ${dualApiModels.length} 个模型 ID（可能仅含首批）；列表不保证每个模型都支持文本自检，可手动填写。原有模型不会被自动替换。`;
    return '可点击刷新模型；获取不到列表时仍可手动填写模型 ID。';
}

function updateDualApiModelControl() {
    const settings = getUiSettings();
    const dual = settings?.dualApi;
    if (!dual) return;

    const select = document.getElementById('stsc_dual_model');
    const button = document.getElementById('stsc_refresh_models');
    const status = document.getElementById('stsc_dual_model_status');
    if (!select) return;

    select.innerHTML = dualApiModelOptionsHtml(dual);
    const endpoint = normalizeDualApiBaseUrl(dual.endpoint);
    select.disabled = !endpoint || dualApiModelsLoading || !dualApiModels.length;

    if (dualApiModels.length) select.value = dualApiModels.includes(dual.model) ? dual.model : '';

    if (button) {
        button.disabled = !endpoint || dualApiModelsLoading || !getProvider(dual).models;
        button.textContent = dualApiModelsLoading ? '获取中…' : '刷新模型';
    }

    if (status) {
        status.textContent = dualApiModelStatusText(dual);
        status.classList.toggle('stsc-model-status-error', Boolean(dualApiModelsError));
        status.classList.toggle('stsc-model-status-success', Boolean(dualApiModels.length && !dualApiModelsError));
    }
}

function resetDualApiModelState() {
    dualApiModelsController?.abort();
    dualApiModelsController = null;
    invalidateApiConnectionTest();
    dualApiModels = [];
    dualApiModelsLoading = false;
    dualApiModelsError = '';
    dualApiModelsSignature = '';
    if (dualApiModelFetchTimer) {
        clearTimeout(dualApiModelFetchTimer);
        dualApiModelFetchTimer = null;
    }
    updateDualApiModelControl();
}

function invalidateApiConnectionTest() {
    dualApiConnectionTestResult = null;
    $('#stsc_api_test_status').html('<i class="stsc-signal is-na"></i>自检API尚未测试');
}

function scheduleDualApiModelFetch(delay = 650, { force = false, showToast = false } = {}) {
    if (dualApiModelFetchTimer) clearTimeout(dualApiModelFetchTimer);
    dualApiModelFetchTimer = setTimeout(() => {
        dualApiModelFetchTimer = null;
        fetchDualApiModels({ force, showToast });
    }, Math.max(0, Number(delay) || 0));
}

async function fetchDualApiModels({ force = false, showToast = false } = {}) {
    const settings = getUiSettings();
    const dual = settings?.dualApi;
    if (!dual) return [];

    const endpoint = normalizeDualApiBaseUrl(dual.endpoint);
    if (!endpoint || !getProvider(dual).models || (providerId(dual.provider) !== 'custom' && !String(dual.apiKey || '').trim())) {
        dualApiModels = [];
        dualApiModelsError = '';
        dualApiModelsSignature = '';
        updateDualApiModelControl();
        return [];
    }

    const signature = dualApiConnectionSignature(dual);
    if (!force && signature === dualApiModelsSignature && (dualApiModelsLoading || dualApiModels.length || dualApiModelsError)) {
        updateDualApiModelControl();
        return dualApiModels;
    }

    dualApiModelsLoading = true;
    dualApiModelsError = '';
    dualApiModelsSignature = signature;
    dualApiModelsController?.abort();
    const controller = new AbortController();
    dualApiModelsController = controller;
    const timer = setTimeout(() => controller.abort(), 20000);
    updateDualApiModelControl();

    try {
        const payload = await requestProvider('status', buildModelsRequest(dual), {
            headers: ctx()?.getRequestHeaders?.() || {},
            signal: controller.signal,
        });
        if (dualApiModelsController !== controller || dualApiConnectionSignature(getUiSettings()?.dualApi) !== signature) {
            return [];
        }

        const models = extractModelIds(payload, dual);
        if (!models.length) throw new Error('接口没有提供模型列表；可手动填写模型 ID 后测试连接。');

        dualApiModels = models;
        dualApiModelsError = '';
        if (showToast) toastr.success(`已获取 ${models.length} 个模型。`, '墨提斯之镜');
        return models;
    } catch (error) {
        if (dualApiModelsController !== controller || dualApiConnectionSignature(getUiSettings()?.dualApi) !== signature) {
            return [];
        }
        dualApiModels = [];
        dualApiModelsError = `模型列表不可用：${error.name === 'AbortError' ? '读取超时。' : error.message} 可手动填写模型后测试连接。`;
        if (showToast) toastr.error(dualApiModelsError, '墨提斯之镜');
        return [];
    } finally {
        clearTimeout(timer);
        if (dualApiModelsController === controller && dualApiConnectionSignature(getUiSettings()?.dualApi) === signature) {
            dualApiModelsController = null;
            dualApiModelsLoading = false;
            updateDualApiModelControl();
        }
    }
}

function apiTestSignature(dual) {
    return dualApiConnectionSignature(dual) + '\n' + JSON.stringify([
        dual?.model, dual?.maxTokens, dual?.temperature, dual?.topP, dual?.reasoningEffort,
    ]);
}

async function testDualApiConnection() {
    if (dualApiConnectionTestBusy) return;
    const dual = { ...getUiSettings().dualApi };
    const signature = apiTestSignature(dual);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), normalizeDualApiTimeout(dual.timeoutSeconds) * 1000);
    dualApiConnectionTestBusy = true;
    const button = document.getElementById('stsc_test_api_connection');
    if (button) { button.disabled = true; button.textContent = '测试中…'; }
    try {
        await testConnection(dual, { headers: ctx()?.getRequestHeaders?.() || {}, signal: controller.signal });
        if (apiTestSignature(getUiSettings().dualApi) !== signature) return;
        dualApiConnectionTestResult = { signature, ok: true };
        toastr.success('连接成功，所选模型已返回文本。请保存设置后使用。', '墨提斯之镜');
    } catch (error) {
        if (apiTestSignature(getUiSettings().dualApi) !== signature) return;
        dualApiConnectionTestResult = { signature, ok: false };
        toastr.error(error.name === 'AbortError' ? '连接测试超时，请稍后再试。' : error.message, '墨提斯之镜');
    } finally {
        clearTimeout(timeout);
        dualApiConnectionTestBusy = false;
        renderSettingsTab();
        updateSaveState();
    }
}

function saveSettings() {
    ctx()?.saveSettingsDebounced?.();
}

function getDevSettingsForMigration() {
    const settings = ctx()?.extensionSettings?.[STSC_DEV_MODULE];
    return settings && typeof settings === 'object' && !Array.isArray(settings)
        && Array.isArray(settings.presets) ? settings : null;
}

function applyDevSettingsMigration({ restore = false } = {}) {
    if (pendingRun || dualApiBusy || testBusy) throw new Error('请等本轮生成或测试结束后再迁移设置。');
    if (editDirty) throw new Error('请先保存或放弃当前未保存的更改。');
    const all = ctx()?.extensionSettings;
    if (!all) throw new Error('当前酒馆设置尚未就绪。');
    const source = restore ? all[STSC_DEV_MIGRATION_BACKUP] : getDevSettingsForMigration();
    if (!source) throw new Error(restore ? '没有可恢复的迁移前设置。' : '当前酒馆未找到 DEV 设置。');
    const previous = clone(normalizeSettings());
    const devEnabledBefore = all[STSC_DEV_MODULE]?.enabled;
    const next = clone(source);
    // 迁入的是配置，不搬动聊天记录或另一版的自检结果。
    if (!restore) {
        next.enabled = true;
        next.updateNotice = clone(DEFAULT_SETTINGS.updateNotice);
    }
    all[STSC_MODULE] = next;
    try {
        normalizeSettings();
    } catch (error) {
        all[STSC_MODULE] = previous;
        if (all[STSC_DEV_MODULE]) all[STSC_DEV_MODULE].enabled = devEnabledBefore;
        saveSettings();
        throw error;
    }
    // 重复复制仍保留最初的测试版备份，直到用户恢复它；正式版始终只读。
    if (!restore && !all[STSC_DEV_MIGRATION_BACKUP]) all[STSC_DEV_MIGRATION_BACKUP] = previous;
    if (restore) delete all[STSC_DEV_MIGRATION_BACKUP];
    editDraft = clone(all[STSC_MODULE]);
    editDirty = false;
    dualApiModels = [];
    dualApiModelsError = '';
    clearRuntimePrompts();
    saveSettings();
    return all[STSC_MODULE];
}

function openDevMigrationDialog(restore = false) {
    if (editDirty || pendingRun || dualApiBusy || testBusy) {
        toastr.warning('请先等生成结束，并保存或放弃未保存的更改，再操作。', '墨提斯之镜');
        return;
    }
    openDialog(restore ? '恢复迁入前的正式版设置' : '从 DEV 迁入设置',
        `<div class="stsc-muted">${restore
            ? '将用迁入前自动备份的正式版设置替换当前配置。DEV 设置和聊天记录保持原样。'
            : '将用同一酒馆保存的 DEV 预设、角色绑定、资料库、快捷指令、API配置及界面设置替换当前正式版配置。迁入前会自动备份，之后可恢复。正式版会启用，DEV 插件开关会关闭。请在两版生成均已结束后操作。'}</div>`,
        `<button class="menu_button" type="button" data-dialog-action="cancel">取消</button><button class="menu_button" type="button" data-dialog-action="${restore ? 'confirm-restore-dev-migration' : 'confirm-import-dev-settings'}">${restore ? '恢复设置' : '迁入并保存'}</button>`);
}

function devMigrationSettingsHtml() {
    const hasDev = Boolean(getDevSettingsForMigration());
    const hasBackup = Boolean(ctx()?.extensionSettings?.[STSC_DEV_MIGRATION_BACKUP]);
    if (!hasDev && !hasBackup) return '';
    return `<div class="stsc-section">
        <div class="stsc-section-title">DEV 设置迁移 ${uiHelp("DEV 设置迁移", `<p>升级默认沿用正式版设置。如果希望继续使用测试时的配置，可从同一酒馆的 DEV 迁入。迁入前自动备份，API密钥只保存在酒馆设置中。</p>`)}</div>
        <div class="stsc-toolbar" style="margin-top:9px">
            ${hasDev ? '<button class="menu_button" type="button" data-action="import-dev-settings">从 DEV 迁入设置</button>' : ''}
            ${hasBackup ? '<button class="menu_button" type="button" data-action="restore-dev-migration">恢复迁入前的设置</button>' : ''}
        </div>
    </div>`;
}

function getUiSettings() {
    return editDraft || normalizeSettings();
}

function apiProfileConfig(dual = {}) {
    const config = Object.fromEntries(API_PROFILE_FIELDS.map(field => [field, dual[field] ?? DEFAULT_SETTINGS.dualApi[field]]));
    config.provider = providerId(config.provider);
    for (const field of ['endpoint', 'apiKey', 'model', 'temperature', 'topP', 'reasoningEffort', 'preamble']) config[field] = String(config[field] ?? '');
    config.maxTokens = normalizeMaxTokens(config.maxTokens);
    config.timeoutSeconds = normalizeDualApiTimeout(config.timeoutSeconds);
    config.retryTransient = Boolean(config.retryTransient);
    config.stream = config.stream !== false;
    return config;
}

function normalizeApiProfiles(settings) {
    const ids = new Set();
    settings.apiProfiles = (Array.isArray(settings.apiProfiles) ? settings.apiProfiles : [])
        .filter(profile => isPlainObject(profile) && isPlainObject(profile.config))
        .map(profile => {
            let id = String(profile.id || '').trim();
            if (!id || ids.has(id)) id = uid('api');
            ids.add(id);
            return { id, name: String(profile.name || '未命名API配置').trim().slice(0, 80) || '未命名API配置', config: apiProfileConfig(profile.config) };
        });
    settings.activeApiProfileId = String(settings.activeApiProfileId || '');
    if (!ids.has(settings.activeApiProfileId)) settings.activeApiProfileId = '';
}

function rememberActiveApiProfile(settings) {
    const profile = settings.apiProfiles.find(item => item.id === settings.activeApiProfileId);
    if (profile) profile.config = apiProfileConfig(settings.dualApi);
}

function switchApiProfile(id, settings = getUiSettings()) {
    const profile = settings.apiProfiles.find(item => item.id === id);
    if (id && !profile) return false;
    rememberActiveApiProfile(settings);
    settings.activeApiProfileId = id;
    if (profile) settings.dualApi = { ...settings.dualApi, ...apiProfileConfig(profile.config) };
    return true;
}

function apiProfileName(value, settings, excludeId = '') {
    const name = String(value || '').trim();
    if (!name || name.length > 80) throw new Error('请填写1—80字的API配置名称。');
    if (settings.apiProfiles.some(item => item.id !== excludeId && item.name.toLowerCase() === name.toLowerCase())) throw new Error('这个API配置名称已存在，请换一个名称。');
    return name;
}

function createApiProfile(name, settings = getUiSettings()) {
    name = apiProfileName(name, settings);
    const profile = { id: uid('api'), name, config: apiProfileConfig(settings.dualApi) };
    settings.apiProfiles.push(profile);
    settings.activeApiProfileId = profile.id;
    return profile;
}

function renameApiProfile(name, settings = getUiSettings()) {
    const profile = settings.apiProfiles.find(item => item.id === settings.activeApiProfileId);
    if (!profile) return false;
    profile.name = apiProfileName(name, settings, profile.id);
    return true;
}

function deleteApiProfile(id, settings = getUiSettings()) {
    if (!settings.apiProfiles.some(item => item.id === id)) return false;
    rememberActiveApiProfile(settings);
    settings.apiProfiles = settings.apiProfiles.filter(item => item.id !== id);
    if (settings.activeApiProfileId === id) {
        const next = settings.apiProfiles[0];
        settings.activeApiProfileId = next?.id || '';
        settings.dualApi = { ...settings.dualApi, ...apiProfileConfig(next?.config) };
    }
    return true;
}

function beginEditSession() {
    editDraft = clone(normalizeSettings());
    editDirty = false;
    pendingUnsavedAction = null;
    updateSaveState();
}

function markDirty() {
    if (!editDraft) editDraft = clone(normalizeSettings());
    editDirty = true;
    updateSaveState();
}

function commitEditDraft({ notify = true } = {}) {
    if (!editDraft) return;
    const context = ctx();
    if (!context?.extensionSettings) return;
    // Checks/read receipts can change while a settings draft is open.
    // Save the edited switch without rolling back live notification metadata.
    editDraft.updateNotice = {
        ...normalizeSettings().updateNotice,
        enabled: editDraft.updateNotice?.enabled !== false,
    };
    rememberActiveApiProfile(editDraft);
    context.extensionSettings[STSC_MODULE] = clone(editDraft);
    const savedSettings = normalizeSettings();
    if (!savedSettings?.enabled) {
        // 用户关闭插件后立刻终止尚未完成的本轮检测，避免回复完成时被误判为“未输出自检”。
        pendingRun = null;
        dualApiBusy = false;
        clearRuntimePrompts();
    }
    saveSettings();
    editDraft = clone(context.extensionSettings[STSC_MODULE]);
    editDirty = false;
    applyTheme(editDraft);
    renderAll();
    refreshPluginUpdateNotice();
    if (notify) toastr.success('更改已保存。', '墨提斯之镜');
}

function discardEditDraft({ notify = false } = {}) {
    editDraft = clone(normalizeSettings());
    editDirty = false;
    applyTheme(editDraft);
    renderAll();
    if (notify) toastr.info('已放弃未保存的更改。', '墨提斯之镜');
}

function updateSaveState() {
    const $button = $('#stsc_save_changes');
    const $state = $('#stsc_save_state');
    if (!$button.length) return;
    $button.prop('disabled', !editDirty).toggleClass('stsc-save-dirty', editDirty);
    $state.text(editDirty ? '有未保存的更改' : '已保存').toggleClass('stsc-unsaved', editDirty);
}

function runPendingUnsavedAction() {
    const action = pendingUnsavedAction;
    pendingUnsavedAction = null;
    if (typeof action === 'function') action();
}

function requestUnsavedDecision(action) {
    if (!editDirty) {
        action?.();
        return;
    }
    pendingUnsavedAction = action;
    openDialog(
        '当前内容尚未保存',
        '<div class="stsc-unsaved-message">要保存这次修改吗？放弃后会恢复上次保存的内容。</div>',
        '<button class="menu_button" type="button" data-dialog-action="unsaved-cancel">继续编辑</button>' +
        '<button class="menu_button stsc-danger-button" type="button" data-dialog-action="unsaved-discard">放弃更改</button>' +
        '<button class="menu_button stsc-primary-button" type="button" data-dialog-action="unsaved-save">保存并继续</button>',
        'unsaved'
    );
}

function applyTheme(settings = getUiSettings()) {
    const theme = settings?.appearance?.theme || DEFAULT_SETTINGS.appearance.theme;
    const mode = settings?.appearance?.themeMode === 'night' ? 'night' : 'day';
    $('#stsc_manager_overlay, #stsc_dialog_overlay, #stsc_help_dialog, #stsc_floating_root, #stsc_floating_panel')
        .attr('data-stsc-theme', theme).attr('data-stsc-mode', mode);
}

function applyFloatingAppearance(settings = getUiSettings()) {
    const appearance = settings?.appearance || DEFAULT_SETTINGS.appearance;
    const style = ['theme', 'glass', 'solid', 'minimal'].includes(appearance.floatingStyle) ? appearance.floatingStyle : 'theme';
    const buttonOpacity = clampNumber(appearance.floatingOpacity, 0.1, 1, DEFAULT_SETTINGS.appearance.floatingOpacity);
    const buttonSize = clampNumber(appearance.floatingButtonSize, 34, 50, 50);
    const width = clampNumber(appearance.floatingWidth, 300, 680, DEFAULT_SETTINGS.appearance.floatingWidth);
    const height = clampNumber(appearance.floatingHeight, 300, 820, DEFAULT_SETTINGS.appearance.floatingHeight);
    const panel = document.getElementById('stsc_floating_panel');
    const root = document.getElementById('stsc_floating_root');
    const button = document.getElementById('stsc_floating_button');
    if (!panel) return;

    panel.dataset.floatingStyle = style;
    panel.style.setProperty('--stsc-floating-preferred-width', `${Math.round(width)}px`);
    panel.style.setProperty('--stsc-floating-preferred-height', `${Math.round(height)}px`);
    const iconPadding = Math.round(buttonSize * 0.04);
    const badgeSize = Math.round(clampNumber(buttonSize * 0.38, 15, 19, 19));
    const badgeFontSize = Math.round(clampNumber(buttonSize * 0.24, 9, 12, 12));
    const badgeTop = Math.round(clampNumber(buttonSize * -0.08, -4, -3, -4));
    const badgeRight = Math.round(clampNumber(buttonSize * -0.06, -3, -2, -3));
    root?.style?.setProperty('--stsc-floating-button-size', `${Math.round(buttonSize)}px`);
    root?.style?.setProperty('--stsc-floating-icon-padding', `${iconPadding}px`);
    root?.style?.setProperty('--stsc-floating-badge-size', `${badgeSize}px`);
    root?.style?.setProperty('--stsc-floating-badge-font-size', `${badgeFontSize}px`);
    root?.style?.setProperty('--stsc-floating-badge-top', `${badgeTop}px`);
    root?.style?.setProperty('--stsc-floating-badge-right', `${badgeRight}px`);
    button?.style?.setProperty('--stsc-idle-opacity', String(buttonOpacity));

    $('#stsc_floating_opacity_value').text(`${Math.round(buttonOpacity * 100)}%`);
    $('#stsc_floating_button_size_value').text(`${Math.round(buttonSize)}px`);
    $('#stsc_floating_width_value').text(`${Math.round(width)}px`);
    $('#stsc_floating_height_value').text(`${Math.round(height)}px`);
}

function visibleRect(selector) {
    const element = document.querySelector(selector);
    if (!element) return null;
    const style = getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden') return null;
    const rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return rect;
}

function floatingViewportMetrics() {
    const button = document.getElementById('stsc_floating_button');
    const size = Math.max(34, button?.getBoundingClientRect?.().width || 50);
    const compact = window.matchMedia?.('(max-width: 700px)')?.matches;
    const margin = compact ? 8 : 14;
    const viewportHeight = window.visualViewport?.height || window.innerHeight || document.documentElement.clientHeight || 800;
    const viewportWidth = window.visualViewport?.width || window.innerWidth || document.documentElement.clientWidth || 1200;

    // 尽量避开 SillyTavern 顶部菜单；找不到时使用安全预留值。
    const topSelectors = ['#top-bar', '#top-settings-holder', '.top-bar', '#sheld'];
    let topSafe = compact ? 52 : 44;
    for (const selector of topSelectors) {
        const rect = visibleRect(selector);
        if (rect && rect.top <= 8 && rect.bottom < viewportHeight * 0.35) {
            topSafe = Math.max(topSafe, rect.bottom + margin);
        }
    }

    // 尽量避开输入框和底部操作栏；找不到时使用安全预留值。
    const bottomSelectors = ['#send_form', '#form_sheld', '#send_textarea', '.send_form'];
    let bottomSafe = compact ? 94 : 76;
    for (const selector of bottomSelectors) {
        const rect = visibleRect(selector);
        if (rect && rect.top > viewportHeight * 0.45 && rect.top < viewportHeight) {
            bottomSafe = Math.max(bottomSafe, viewportHeight - rect.top + margin);
        }
    }

    const minLeft = margin;
    const maxLeft = Math.max(minLeft, viewportWidth - size - margin);
    const minTop = Math.min(Math.max(margin, topSafe), Math.max(margin, viewportHeight - size - margin));
    const maxTop = Math.max(minTop, viewportHeight - size - bottomSafe);
    return { size, margin, viewportHeight, viewportWidth, minLeft, maxLeft, minTop, maxTop, topSafe, bottomSafe };
}

function isMobileFloatingLayout(metrics = floatingViewportMetrics()) {
    const narrowViewport = window.matchMedia?.('(max-width: 700px)')?.matches;
    const coarsePointer = window.matchMedia?.('(pointer: coarse)')?.matches;
    const phoneLikeViewport = Math.min(metrics.viewportWidth, metrics.viewportHeight) <= 700
        && Math.max(metrics.viewportWidth, metrics.viewportHeight) <= 1000;
    return Boolean(narrowViewport || (coarsePointer && phoneLikeViewport));
}

function resolveFloatingEdgeDock(left, metrics = floatingViewportMetrics()) {
    if (!isMobileFloatingLayout(metrics)) return '';
    const threshold = Math.max(28, metrics.size * 0.7);
    if (left <= metrics.minLeft + threshold) return 'left';
    if (left >= metrics.maxLeft - threshold) return 'right';
    return '';
}

function applyFloatingPosition(settings = getUiSettings()) {
    const root = document.getElementById('stsc_floating_root');
    if (!root) return;
    const position = settings?.appearance?.floatingPosition || DEFAULT_SETTINGS.appearance.floatingPosition;
    const metrics = floatingViewportMetrics();
    const { size, margin, minLeft, maxLeft, minTop, maxTop, viewportWidth, viewportHeight, topSafe, bottomSafe } = metrics;
    const leftRatio = clampNumber(position.leftRatio, 0, 1, 0.82);
    const topRatio = clampNumber(position.topRatio, 0, 1, 0.68);
    const requestedDock = ['left', 'right'].includes(position.edgeDock) ? position.edgeDock : '';
    const edgeDock = isMobileFloatingLayout(metrics) ? requestedDock : '';
    const left = edgeDock === 'left'
        ? minLeft
        : edgeDock === 'right'
            ? maxLeft
            : minLeft + (maxLeft - minLeft) * leftRatio;
    const top = minTop + (maxTop - minTop) * topRatio;

    root.style.setProperty('--stsc-safe-top', `${Math.round(topSafe)}px`);
    root.style.setProperty('--stsc-safe-bottom', `${Math.round(bottomSafe)}px`);
    root.style.setProperty('--stsc-edge-tuck-offset', `${Math.round(size * 0.06 + margin)}px`);
    root.style.left = `${Math.round(left)}px`;
    root.style.right = 'auto';
    root.style.top = `${Math.round(top)}px`;
    root.style.bottom = 'auto';
    root.dataset.edgeDock = edgeDock;
    root.classList.toggle('stsc-mobile-edge-docked', Boolean(edgeDock));
    root.dataset.horizontal = left + size / 2 > viewportWidth / 2 ? 'right' : 'left';
    root.dataset.vertical = top + size / 2 > viewportHeight / 2 ? 'bottom' : 'top';
}

function persistFloatingPosition(left, top, edgeDock = '') {
    const actual = normalizeSettings();
    if (!actual) return;
    const { minLeft, maxLeft, minTop, maxTop } = floatingViewportMetrics();
    const safeLeft = clampNumber(left, minLeft, maxLeft, minLeft);
    const safeTop = clampNumber(top, minTop, maxTop, minTop);
    const next = {
        leftRatio: clampNumber((safeLeft - minLeft) / Math.max(1, maxLeft - minLeft), 0, 1, 0.82),
        topRatio: clampNumber((safeTop - minTop) / Math.max(1, maxTop - minTop), 0, 1, 0.68),
        edgeDock: ['left', 'right'].includes(edgeDock) ? edgeDock : '',
    };
    actual.appearance.floatingPosition = next;
    if (editDraft?.appearance) editDraft.appearance.floatingPosition = clone(next);
    saveSettings();
    applyFloatingPosition(editDraft || actual);
}

function floatingVisualViewport() {
    const visual = window.visualViewport;
    const left = Number.isFinite(visual?.offsetLeft) ? visual.offsetLeft : 0;
    const top = Number.isFinite(visual?.offsetTop) ? visual.offsetTop : 0;
    const width = Math.max(240, visual?.width || window.innerWidth || document.documentElement.clientWidth || 390);
    const height = Math.max(260, visual?.height || window.innerHeight || document.documentElement.clientHeight || 700);
    return { left, top, width, height, right: left + width, bottom: top + height };
}

function floatingPanelBoundaries(viewport) {
    const compact = window.matchMedia?.('(max-width: 720px)')?.matches || (window.matchMedia?.('(pointer: coarse)')?.matches && viewport.width < 900);
    const margin = compact ? 8 : 14;
    let topBoundary = viewport.top + margin;
    let bottomBoundary = viewport.bottom - margin;

    const topSelectors = ['#top-bar', '#top-settings-holder', '.top-bar', '#sheld'];
    for (const selector of topSelectors) {
        const rect = visibleRect(selector);
        if (!rect) continue;
        const height = Math.max(0, Math.min(rect.bottom, viewport.bottom) - Math.max(rect.top, viewport.top));
        const startsAtTop = rect.top <= viewport.top + 36;
        const plausibleBar = height >= 24 && height <= Math.min(140, viewport.height * 0.26);
        if (startsAtTop && plausibleBar) topBoundary = Math.max(topBoundary, Math.min(rect.bottom + margin, viewport.top + 140));
    }

    const bottomSelectors = ['#send_form', '#form_sheld', '#send_textarea', '.send_form'];
    for (const selector of bottomSelectors) {
        const rect = visibleRect(selector);
        if (!rect) continue;
        const intersectsBottom = rect.bottom >= viewport.bottom - 48 && rect.top < viewport.bottom;
        const plausibleInput = rect.height >= 34 && rect.height <= Math.min(260, viewport.height * 0.38);
        if (intersectsBottom && plausibleInput) bottomBoundary = Math.min(bottomBoundary, rect.top - margin);
    }

    // 某些移动浏览器会让顶部/底部检测值互相挤压。空间不足时直接回退到视觉视口，绝不让面板塌成一条线。
    const minimumPanelHeight = Math.min(300, Math.max(220, viewport.height - margin * 2));
    if (bottomBoundary - topBoundary < minimumPanelHeight) {
        topBoundary = viewport.top + margin;
        bottomBoundary = viewport.bottom - margin;
    }

    return { compact, margin, topBoundary, bottomBoundary };
}

function setImportantStyle(element, property, value) {
    element?.style?.setProperty?.(property, value, 'important');
}

function layoutFloatingPanel() {
    const panel = document.getElementById('stsc_floating_panel');
    if (!panel || panel.classList.contains('stsc-hidden')) return;

    const viewport = floatingVisualViewport();
    const { compact, margin, topBoundary, bottomBoundary } = floatingPanelBoundaries(viewport);
    const appearance = getUiSettings()?.appearance || DEFAULT_SETTINGS.appearance;
    const preferredWidth = clampNumber(appearance.floatingWidth, 300, 680, DEFAULT_SETTINGS.appearance.floatingWidth);
    const preferredHeight = clampNumber(appearance.floatingHeight, 300, 820, DEFAULT_SETTINGS.appearance.floatingHeight);
    setImportantStyle(panel, 'position', 'fixed');
    setImportantStyle(panel, 'right', 'auto');
    setImportantStyle(panel, 'bottom', 'auto');
    setImportantStyle(panel, 'transform', 'none');
    setImportantStyle(panel, 'box-sizing', 'border-box');
    setImportantStyle(panel, 'display', 'flex');

    if (compact) {
        const availableWidth = Math.max(240, viewport.width - margin * 2);
        const availableHeight = Math.max(220, bottomBoundary - topBoundary);
        const width = Math.min(availableWidth, Math.max(240, preferredWidth));
        const height = Math.min(availableHeight, Math.max(220, preferredHeight));
        const left = viewport.left + Math.max(margin, (viewport.width - width) / 2);
        const top = topBoundary + Math.max(0, (availableHeight - height) / 2);
        setImportantStyle(panel, 'left', `${Math.round(left)}px`);
        setImportantStyle(panel, 'top', `${Math.round(top)}px`);
        setImportantStyle(panel, 'width', `${Math.round(width)}px`);
        setImportantStyle(panel, 'height', `${Math.round(height)}px`);
        setImportantStyle(panel, 'max-width', 'none');
        setImportantStyle(panel, 'max-height', 'none');
        panel.dataset.layout = 'mobile';
        return;
    }

    const button = document.getElementById('stsc_floating_button');
    const buttonRect = button?.getBoundingClientRect?.() || { left: viewport.right - 64, right: viewport.right - 14, top: viewport.top + 90, bottom: viewport.top + 140 };
    const width = Math.min(preferredWidth, viewport.width - margin * 2);
    const height = Math.min(preferredHeight, Math.max(220, viewport.height - margin * 2));
    const openLeft = buttonRect.left + buttonRect.width / 2 < viewport.left + viewport.width / 2;
    const openDown = buttonRect.top + buttonRect.height / 2 < viewport.top + viewport.height / 2;
    const desiredLeft = openLeft ? buttonRect.left : buttonRect.right - width;
    const desiredTop = openDown ? buttonRect.bottom + 10 : buttonRect.top - height - 10;
    const left = clampNumber(desiredLeft, viewport.left + margin, viewport.right - width - margin, viewport.left + margin);
    const top = clampNumber(desiredTop, viewport.top + margin, viewport.bottom - height - margin, viewport.top + margin);

    setImportantStyle(panel, 'left', `${Math.round(left)}px`);
    setImportantStyle(panel, 'top', `${Math.round(top)}px`);
    setImportantStyle(panel, 'width', `${Math.round(width)}px`);
    setImportantStyle(panel, 'height', `${Math.round(height)}px`);
    setImportantStyle(panel, 'max-width', 'none');
    setImportantStyle(panel, 'max-height', 'none');
    panel.dataset.layout = 'desktop';
}

function toggleFloatingPanel(forceOpen = null) {
    const panel = document.getElementById('stsc_floating_panel');
    if (!panel) return;
    const $panel = $(panel);
    const shouldOpen = forceOpen === null ? $panel.hasClass('stsc-hidden') : Boolean(forceOpen);

    if (!shouldOpen) {
        // layoutFloatingPanel 会写入 inline display:flex!important。关闭时必须先移除，
        // 否则移动端的 .stsc-hidden 无法覆盖内联 important，表现为关闭按钮失效。
        panel.style.removeProperty('display');
        $panel.addClass('stsc-hidden').attr('aria-hidden', 'true');
        return;
    }

    $panel.removeClass('stsc-hidden').attr('aria-hidden', 'false');
    renderFloating();
    if (floatingPanelPage === 'check') void markLatestIssueViewed();
    requestAnimationFrame(() => {
        layoutFloatingPanel();
        panel.focus?.({ preventScroll: true });
    });
    setTimeout(layoutFloatingPanel, 80);
}

function beginFloatingDrag(event) {
    if (event.button !== undefined && event.button !== 0) return;
    const root = document.getElementById('stsc_floating_root');
    const button = document.getElementById('stsc_floating_button');
    if (!root || !button) return;
    root.classList.add('stsc-floating-dragging');
    const rect = root.getBoundingClientRect();
    floatingDragState = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startLeft: rect.left,
        startTop: rect.top,
        moved: false,
    };
    button.setPointerCapture?.(event.pointerId);
}

function moveFloatingDrag(event) {
    const state = floatingDragState;
    const root = document.getElementById('stsc_floating_root');
    if (!state || !root || (state.pointerId !== undefined && event.pointerId !== state.pointerId)) return;
    const { minLeft, maxLeft, minTop, maxTop } = floatingViewportMetrics();
    const dx = event.clientX - state.startX;
    const dy = event.clientY - state.startY;
    if (!state.moved && Math.hypot(dx, dy) > 6) {
        state.moved = true;
        toggleFloatingPanel(false);
    }
    if (!state.moved) return;

    const left = clampNumber(state.startLeft + dx, minLeft, maxLeft, minLeft);
    const top = clampNumber(state.startTop + dy, minTop, maxTop, minTop);
    root.style.left = `${Math.round(left)}px`;
    root.style.right = 'auto';
    root.style.top = `${Math.round(top)}px`;
    root.style.bottom = 'auto';
    event.preventDefault();
}

function endFloatingDrag(event) {
    const state = floatingDragState;
    const root = document.getElementById('stsc_floating_root');
    const button = document.getElementById('stsc_floating_button');
    if (!state || !root || (state.pointerId !== undefined && event.pointerId !== state.pointerId)) return;
    floatingDragState = null;
    button?.releasePointerCapture?.(event.pointerId);

    if (event.type === 'pointercancel') {
        root.classList.remove('stsc-floating-dragging');
        return;
    }

    if (state.moved) {
        const rect = root.getBoundingClientRect();
        const edgeDock = resolveFloatingEdgeDock(rect.left);
        persistFloatingPosition(rect.left, rect.top, edgeDock);
        root.classList.remove('stsc-floating-dragging');
        suppressFloatingClickUntil = Date.now() + 450;
        event.preventDefault();
        return;
    }

    root.classList.remove('stsc-floating-dragging');
}

function characterEntityFrom(character, index = '') {
    if (!character) return { key: '', name: '', index: -1 };
    const stableKey = character.avatar || character.data?.avatar || character.data?.name || character.name || String(index);
    return {
        key: `character:${stableKey}`,
        name: character.name || character.data?.name || '未命名角色',
        index: Number(index),
    };
}

function getAllCharacterEntities() {
    const characters = ctx()?.characters;
    if (!Array.isArray(characters)) return [];
    return characters.map((character, index) => characterEntityFrom(character, index)).filter(x => x.key);
}

function findCharacterEntity(key) {
    if (!key) return null;
    return getAllCharacterEntities().find(x => x.key === key) || null;
}

function getCurrentCharacterEntity() {
    const context = ctx();
    if (!context || context.groupId) return { key: '', name: '未找到角色', index: -1 };
    const character = context.characters?.[Number(context.characterId)];
    if (!character) return { key: '', name: '未找到角色', index: -1 };
    return characterEntityFrom(character, Number(context.characterId));
}

function getCurrentEntity() {
    const context = ctx();
    if (!context) return { key: '', name: '未选择角色' };

    if (context.groupId) {
        const group = context.groups?.find?.(x => String(x.id) === String(context.groupId));
        return { key: `group:${context.groupId}`, name: group?.name || '当前群聊' };
    }

    const character = getCurrentCharacterEntity();
    return character.key ? character : { key: '', name: '未选择角色' };
}

function getCurrentChatId() {
    const context = ctx();
    return String(context?.getCurrentChatId?.() ?? context?.chatId ?? '');
}

function getPresetById(id, settings = normalizeSettings()) {
    return settings?.presets.find(x => x.id === id) || null;
}

function getBoundPreset(settings = normalizeSettings()) {
    const character = getCurrentCharacterEntity();
    if (!character.key) return null;
    return settings.presets.find(x => x.kind === 'character' && x.boundCharacterKey === character.key) || null;
}

function getPresetBindingState(preset) {
    if (!preset || preset.kind !== 'character' || !preset.boundCharacterKey) {
        return { status: 'unbound', name: '未绑定' };
    }
    const character = findCharacterEntity(preset.boundCharacterKey);
    if (character) return { status: 'ok', name: character.name };
    return { status: 'missing', name: preset.boundCharacterName || '未知角色' };
}

function referenceApplies(reference) {
    if (!reference.enabled || !reference.content.trim()) return false;
    if (reference.scope === 'global') return true;
    const entity = getCurrentEntity();
    return Boolean(entity.key && reference.characterKey === entity.key);
}

// Library folders are organizational only: never filter/reorder runtime references or plan entries.
function normalizeReferenceGroups(settings) {
    const ids = new Set();
    const names = new Set([normalizePresetName('默认分组')]);
    settings.referenceGroups = (Array.isArray(settings.referenceGroups) ? settings.referenceGroups : []).filter(group => {
        if (!group || typeof group !== 'object' || Array.isArray(group)) return false;
        if (typeof group.id !== 'string' || !group.id || group.id === '*' || ids.has(group.id)) return false;
        if (typeof group.name !== 'string') return false;
        const name = group.name.trim().slice(0, 80);
        if (!name || names.has(normalizePresetName(name))) return false;
        ids.add(group.id); names.add(normalizePresetName(name));
        return true;
    }).map(group => ({id: group.id, name: String(group.name).trim().slice(0, 80)}));
    for (const reference of settings.references) {
        if (!ids.has(reference.groupId)) reference.groupId = '';
    }
}

function referenceGroupsForUi(settings = getUiSettings()) {
    return [{id: '', name: '默认分组'}, ...(settings.referenceGroups || [])];
}

function referenceGroupOptions(selected = '', settings = getUiSettings()) {
    return referenceGroupsForUi(settings).map(group => `<option value="${escapeHtml(group.id)}" ${group.id === selected ? 'selected' : ''}>${escapeHtml(group.name)}</option>`).join('');
}

function setReferenceGroupName(name, id = null, settings = getUiSettings()) {
    const value = String(name || '').trim();
    if (!value || value.length > 80) throw new Error('请输入1～80字的分组名称。');
    if (referenceGroupsForUi(settings).some(group => group.id !== id && normalizePresetName(group.name) === normalizePresetName(value))) {
        throw new Error('已经存在同名分组，请换一个名称。');
    }
    if (id === null) {
        const group = {id: uid('refgroup'), name: value};
        settings.referenceGroups.push(group);
        return group;
    }
    const group = settings.referenceGroups.find(group => group.id === id);
    if (!group) throw new Error('没有找到这个分组；默认分组不能改名。');
    group.name = value;
    return group;
}

function moveReferencesToGroup(ids, groupId, settings = getUiSettings()) {
    if (!referenceGroupsForUi(settings).some(group => group.id === groupId)) throw new Error('目标分组不存在。');
    const selected = new Set(ids);
    let count = 0;
    for (const reference of settings.references) {
        if (selected.has(reference.id) && (reference.groupId || '') !== groupId) { reference.groupId = groupId; count++; }
    }
    return count;
}

function deleteReferenceGroup(id, settings = getUiSettings()) {
    if (!id || !settings.referenceGroups.some(group => group.id === id)) return false;
    moveReferencesToGroup(settings.references.filter(reference => reference.groupId === id).map(reference => reference.id), '', settings);
    settings.referenceGroups = settings.referenceGroups.filter(group => group.id !== id);
    collapsedReferenceGroupIds.delete(id);
    if (referenceGroupFilter === id) referenceGroupFilter = '';
    return true;
}

function moveReferenceInGroup(id, direction, settings = getUiSettings()) {
    const index = settings.references.findIndex(reference => reference.id === id);
    if (index < 0) return false;
    const groupId = settings.references[index].groupId || '';
    const peers = settings.references.filter(reference => (reference.groupId || '') === groupId);
    const next = peers.findIndex(reference => reference.id === id) + direction;
    if (next < 0 || next >= peers.length) return false;
    const other = settings.references.findIndex(reference => reference.id === peers[next].id);
    [settings.references[index], settings.references[other]] = [settings.references[other], settings.references[index]];
    return true;
}

function revealReferenceGroup(referenceId, settings = getUiSettings()) {
    referenceGroupFilter = null;
    const reference = settings.references.find(reference => reference.id === referenceId);
    collapsedReferenceGroupIds.delete(reference?.groupId || '');
}

// Plans own selection/state/order, while the library remains the only source of content.
function normalizeReferencePlans(settings) {
    const references = new Map(settings.references.map(reference => [reference.id, reference]));
    const seen = new Set();
    settings.referencePlans = (Array.isArray(settings.referencePlans) ? settings.referencePlans : [])
        .filter(plan => plan && typeof plan === 'object' && !Array.isArray(plan))
        .map(plan => {
            let id = typeof plan.id === 'string' ? plan.id : '';
            if (!id || seen.has(id)) id = uid('refplan');
            seen.add(id);
            const entries = [];
            const used = new Set();
            for (const entry of Array.isArray(plan.entries) ? plan.entries : []) {
                if (!entry || !references.has(entry.referenceId) || used.has(entry.referenceId)) continue;
                used.add(entry.referenceId);
                entries.push({ referenceId: entry.referenceId, enabled: entry.enabled !== false,
                    addToCheck: Boolean(entry.addToCheck) });
            }
            return { id, name: String(plan.name || '未命名资料方案').trim().slice(0, 80) || '未命名资料方案', entries };
        });
    const bound = new Set();
    settings.referencePlanBindings = (Array.isArray(settings.referencePlanBindings) ? settings.referencePlanBindings : [])
        .filter(binding => {
            if (!binding || typeof binding.characterKey !== 'string' || !binding.characterKey.startsWith('character:')
                || !seen.has(binding.planId) || bound.has(binding.characterKey)) return false;
            bound.add(binding.characterKey);
            return true;
        }).map(binding => ({ characterKey: binding.characterKey, characterName: String(binding.characterName || ''), planId: binding.planId }));
    if (!seen.has(settings.defaultReferencePlanId)) settings.defaultReferencePlanId = '';
}

function getReferencePlan(id, settings = getUiSettings()) {
    return settings.referencePlans?.find(plan => plan.id === id) || null;
}

function getEffectiveReferencePlan(settings = normalizeSettings()) {
    const character = getCurrentCharacterEntity();
    const binding = settings.referencePlanBindings?.find(item => item.characterKey === character.key);
    return getReferencePlan(binding?.planId, settings) || getReferencePlan(settings.defaultReferencePlanId, settings);
}

function referencePlanName(name, excludeId = '', settings = getUiSettings()) {
    const value = String(name || '').trim();
    if (!value || value.length > 80) throw new Error('资料方案名称需为1—80字。');
    if (settings.referencePlans.some(plan => plan.id !== excludeId && normalizePresetName(plan.name) === normalizePresetName(value))) {
        throw new Error('已经存在同名资料方案，请换一个名称。');
    }
    return value;
}

function addReferencePlanEntries(plan, ids, settings = getUiSettings()) {
    const used = new Set(plan.entries.map(entry => entry.referenceId));
    for (const id of ids) {
        const reference = settings.references.find(item => item.id === id);
        if (!reference || used.has(id)) continue;
        used.add(id);
        plan.entries.push({ referenceId: id, enabled: true, addToCheck: Boolean(reference.addToCheck) });
    }
}

function createReferencePlan(name, ids, settings = getUiSettings()) {
    const plan = { id: uid('refplan'), name: referencePlanName(name, '', settings), entries: [] };
    addReferencePlanEntries(plan, ids, settings);
    settings.referencePlans.push(plan);
    return plan;
}

function bindReferencePlan(id, settings = getUiSettings()) {
    const character = getCurrentCharacterEntity();
    if (!character.key) throw new Error('请先进入一个角色卡聊天，再绑定资料方案。');
    if (!getReferencePlan(id, settings)) throw new Error('资料方案已不存在。');
    settings.referencePlanBindings = settings.referencePlanBindings.filter(item => item.characterKey !== character.key);
    settings.referencePlanBindings.push({ characterKey: character.key, characterName: character.name, planId: id });
}

function deleteReferencePlan(id, settings = getUiSettings()) {
    settings.referencePlans = settings.referencePlans.filter(plan => plan.id !== id);
    settings.referencePlanBindings = settings.referencePlanBindings.filter(binding => binding.planId !== id);
    if (settings.defaultReferencePlanId === id) settings.defaultReferencePlanId = '';
}

function getActiveReferences(settings = normalizeSettings()) {
    const plan = getEffectiveReferencePlan(settings);
    if (plan) {
        const references = new Map(settings.references.map(reference => [reference.id, reference]));
        // Membership/binding replaces the library's legacy enabled/scope flags for this plan only.
        return plan.entries.filter(entry => entry.enabled).map(entry => {
            const reference = references.get(entry.referenceId);
            return reference ? { ...reference, enabled: true, addToCheck: entry.addToCheck } : null;
        }).filter(reference => reference && reference.content.trim());
    }
    return settings.references.filter(referenceApplies);
}

function makeReferenceQuestion(reference) {
    const config = referenceTypeConfig(reference.type);
    const text = String(reference.autoQuestion || config.autoQuestion || '')
        .replaceAll('{{name}}', reference.name || '未命名资料')
        .trim() || `请说明本轮是否遵守了【${reference.name || '未命名资料'}】。`;

    return {
        id: `ref_${reference.id}`,
        text,
        type: 'open',
        length: 'standard',
        requireEvidence: true,
        enabled: true,
        source: `参考资料库-${config.label}-${reference.name}`,
    };
}

function makeDualApiReferenceQuestion(reference) {
    const config = referenceTypeConfig(reference.type);
    const name = reference.name || '未命名资料';
    const textByType = {
        style: `请根据【${name}】文风资料，完整说明本轮正文具体应如何输出，包括语言风格、句式节奏、描写重点、台词特点以及必须避免的表达。答案必须复述本轮真正需要执行的具体规则，使没有读取该资料的写作模型仅凭答案也能准确执行；不得只回答“遵照资料”“按上述要求”或使用其他模糊指代。`,
        restriction: `请根据【${name}】限制资料，完整列出本轮必须遵守的限制、禁止出现的内容、允许保留的表现，以及正文应如何具体规避违规。答案必须复述实际限制，使没有读取该资料的写作模型也能独立执行；不得只回答“会遵守”“没有违反”或使用其他模糊指代。`,
        other: `请根据【${name}】资料，提取与本轮剧情有关的具体信息，并完整说明这些信息将如何影响角色判断、行动、台词、剧情发展或输出格式。答案必须包含正文生成所需的实际内容，使没有读取该资料的写作模型也能独立执行；不得只引用资料名称或使用“按资料处理”等模糊指代。`,
    };

    return {
        id: `ref_${reference.id}`,
        text: textByType[reference.type] || textByType.other,
        type: 'open',
        length: 'detailed',
        requireEvidence: true,
        enabled: true,
        source: `参考资料库-${config.label}-${name}`,
        referenceId: reference.id,
    };
}

function getDualApiQuestions(settings = normalizeSettings()) {
    const questions = getActiveQuestions(settings).map(question => clone(question));
    const referenceMap = new Map(getActiveReferences(settings).map(reference => [`ref_${reference.id}`, reference]));
    return questions.map(question => {
        const reference = referenceMap.get(question.id);
        return reference ? makeDualApiReferenceQuestion(reference) : question;
    });
}

function getActiveQuestions(settings = normalizeSettings()) {
    const result = [];
    const general = settings.presets.find(x => x.id === settings.generalPresetId);
    const character = getBoundPreset(settings);

    if (settings.generalEnabled && general?.enabled) {
        for (const question of general.questions.filter(x => x.enabled && x.text.trim())) {
            result.push({ ...clone(question), source: `通用自检预设-${general.name}` });
        }
    }

    if (settings.characterEnabled && character?.enabled && character.id !== general?.id) {
        for (const question of character.questions.filter(x => x.enabled && x.text.trim())) {
            result.push({ ...clone(question), source: `角色自检预设-${character.name}` });
        }
    }

    for (const reference of getActiveReferences(settings)) {
        if (reference.addToCheck) result.push(makeReferenceQuestion(reference));
    }

    return result;
}

function getSelectedTemporaryInstructions({ consume = false, settings = null } = {}) {
    settings ||= normalizeSettings();
    const persistentSet = new Set(settings.persistentInstructionIds || []);
    const pendingSet = new Set(settings.pendingInstructionIds || []);
    const selected = settings.temporaryInstructions
        .filter(instruction => (persistentSet.has(instruction.id) || pendingSet.has(instruction.id)) && instruction.content.trim())
        .map(instruction => ({
            ...instruction,
            activation: persistentSet.has(instruction.id) ? 'always' : 'once',
        }));

    if (consume && settings.pendingInstructionIds.length) {
        const consumed = new Set(settings.pendingInstructionIds);
        settings.pendingInstructionIds = [];
        // A saved one-shot may finish while unrelated one-shots are still being drafted.
        if (editDraft) editDraft.pendingInstructionIds = editDraft.pendingInstructionIds.filter(id => !consumed.has(id));
        saveSettings();
        renderAll();
    }

    return selected;
}

function positionLabel(position) {
    return {
        before: '系统最前（默认）',
        prompt: '主提示词内',
        chat: '聊天深度',
    }[position] || position;
}

function lengthInstruction(length) {
    return {
        brief: '简短：一句话或非常精炼的结论',
        standard: '标准：一至两句话，说明结论和必要依据',
        detailed: '详细：二至四句话，说明结论、依据、风险与修正方向',
    }[length] || '标准回答';
}

function buildQuestionXml(questions) {
    // Preset provenance is UI metadata, not part of the model's task.
    // Keep it on the internal question/result objects; never serialize it here.
    return questions.map((question, index) => {
        const requestId = `q${index + 1}`;
        const typeRule = question.type === 'boolean'
            ? '判断题：answer字段必须以“是”或“否”开头，再补充具体说明。'
            : '开放问答题：answer字段必须给出具体结论，不得只写“已注意”“会遵守”。';
        const evidenceRule = question.requireEvidence
            ? '必须另外输出非空的evidence字段，用一句话写明可核对的剧情、角色设定或世界观依据；不得把依据只混写在answer字段里。'
            : '无需强制输出evidence字段；回答必须明确。';
        const requiredFields = question.requireEvidence ? 'answer,evidence' : 'answer';
        return [
            `<question id="${requestId}" index="${index + 1}" evidence_required="${question.requireEvidence ? 'true' : 'false'}">`,
            `<text>${escapeXml(question.text)}</text>`,
            `<type>${typeRule}</type>`,
            `<length>${lengthInstruction(question.length)}</length>`,
            `<evidence_rule>${evidenceRule}</evidence_rule>`,
            `<required_fields>${requiredFields}</required_fields>`,
            `</question>`,
        ].join('\n');
    }).join('\n');
}

function buildSinglePrompt(questions) {
    // Keep the single-call task concise without changing the secondary API protocol.
    // Match the example to the actual IDs/evidence requirements, not two fictional items.
    const questionXml = questions.map((question, index) => [
        `<question id="q${index + 1}" type="${question.type === 'boolean' ? 'boolean' : 'open'}" evidence_required="${question.requireEvidence ? 'true' : 'false'}">`,
        `<text>${escapeXml(question.text)}</text>`,
        `<length>${lengthInstruction(question.length)}</length>`,
        '</question>',
    ].join('\n')).join('\n');
    const answerTemplate = questions.map((question, index) =>
        `<item id="q${index + 1}"><answer>本题的具体结论</answer>${question.requireEvidence ? '<evidence>支持本题结论的具体依据</evidence>' : ''}</item>`
    ).join('\n');
    return `
[本轮输出要求]
保留当前模型与预设原有的思考设置和处理流程；本插件不要求跳过已有流程，也不要求新增或展开内部推理。
如果预设原本要求以可见的thinking等标签开头，仍保留这个开头及原有流程；在其正常闭合后，再输出自检答案 → 正文。没有这类可见标签时，无需为了插件新增它们。
本次最终回复需要实际输出两部分，顺序为：自检答案 → 正文。
自检答案是回复中必须提交的最终结果，不能只在内部完成检查后直接输出正文。
自检区闭合后，继续按当前角色卡、预设和用户要求输出正文、对白、状态栏及原有HTML/XML格式；这些正文格式不替代自检区。

答案规则：
- 根据当前角色设定、世界观、聊天记录及用户最新消息，按顺序回答全部${questions.length}题；每题对应一个同编号的item，不漏题、不合并、不改编号。
- answer写本轮具体结论与写作方案，并遵守题目的length要求；不得只写“已注意”“会遵守”。正文应落实这些结论。
- type="boolean"：answer以“是”或“否”开头，用标点分隔后补充具体说明；type="open"：直接给出具体结论。
- evidence_required="true"：同一item内必须另写非空evidence，给出可核对的剧情、角色设定或世界观依据，不要只把依据混在answer里。false时不强制evidence。
- 自检只提交最终结论，不替代预设原有流程；不能把“已在思考中检查”当作已经交付自检答案。自检与正文放在已有think/thinking/reasoning/analysis等标签正常闭合之后，不放进这些标签内部。

本轮问题：
${questionXml}

自检格式模板（将占位文字替换为本轮实际答案；不是照抄模板）：
<stsc_self_check>
${answerTemplate}
</stsc_self_check>

请在原有流程之后交付完整自检区，再开始正文；不要因为插件要求自检而跳过原有流程，也不要因为已有思考就省略自检区。自检区内只放item/answer/evidence，不加入说明文字或代码围栏；正文保留原有格式，不套用新的插件标签。
`.trim();
}

function buildReferencePrompt(reference) {
    const config = referenceTypeConfig(reference.type);
    return `
[墨提斯之镜 插件｜参考资料库｜${config.promptTitle}：${reference.name}]
${config.promptLead}

${reference.content.trim()}
`.trim();
}

function buildTemporaryPrompt(instructions) {
    const items = instructions.map((instruction, index) => {
        const modeLabel = instruction.activation === 'always' ? '常开' : '临时一轮';
        return `${index + 1}. 【${instruction.name}｜${modeLabel}】${instruction.content.trim()}`;
    }).join('\n');
    return `
[墨提斯之镜 插件｜本轮启用的快捷指令]
以下指令必须落实到本次回复中，不得在正文中复述、解释或暴露这些指令：
${items}
`.trim();
}

function setRuntimePrompt(key, text, config) {
    const context = ctx();
    if (!context?.setExtensionPrompt) return;
    const position = POSITION_MAP[config.position] ?? POSITION_MAP.before;
    const depth = clampNumber(config.depth, 0, 20, 0);
    const role = ROLE_MAP[config.role] ?? ROLE_MAP.system;
    context.setExtensionPrompt(key, text, position, depth, false, role);
    runtimePromptKeys.add(key);
}

function clearRuntimePrompt(key) {
    const context = ctx();
    if (!context?.setExtensionPrompt) return;
    try {
        context.setExtensionPrompt(key, '', -1, 0, false, 0);
    } catch (error) {
        console.warn('[STSC] 清理注入失败：', key, error);
    }
    runtimePromptKeys.delete(key);
}

function clearRuntimePrompts() {
    for (const key of [...runtimePromptKeys]) clearRuntimePrompt(key);
}

function applyReferencePrompts(references) {
    for (const reference of references) {
        setRuntimePrompt(`stsc_ref_${reference.id}`, buildReferencePrompt(reference), reference);
    }
}

function applyTemporaryPrompt(instructions, injection) {
    if (!instructions.length) return;
    setRuntimePrompt('stsc_one_shot', buildTemporaryPrompt(instructions), injection);
}

function compactPromptText(value) {
    return String(value ?? '').replace(/\r\n/g, '\n').trim();
}

function getCharacterField(character, field) {
    const direct = character?.[field];
    const nested = character?.data?.[field];
    return compactPromptText(direct ?? nested ?? '');
}

function compactDualApiRetryText(value, limit) {
    const text = compactPromptText(value);
    if (text.length <= limit) return text;
    const half = Math.max(1, Math.floor((limit - 40) / 2));
    return `${text.slice(0, half)}\n…（精简重试已省略中段）…\n${text.slice(-half)}`;
}

function formatCharacterCardForDualApi(character, { compact = false } = {}) {
    if (!character) return '';
    const fields = [
        ['角色名称', getCharacterField(character, 'name')],
        ['角色描述', getCharacterField(character, 'description')],
        ['性格', getCharacterField(character, 'personality')],
        ['场景', getCharacterField(character, 'scenario')],
        ['角色系统提示', getCharacterField(character, 'system_prompt')],
        ...(!compact ? [
            ['历史后置指令', getCharacterField(character, 'post_history_instructions')],
            ['示例对话', getCharacterField(character, 'mes_example')],
            ['首条消息', getCharacterField(character, 'first_mes')],
        ] : []),
    ].filter(([, value]) => value);
    if (!fields.length) return '';
    const text = fields.map(([label, value]) => `【${label}】\n${value}`).join('\n\n');
    return compact ? compactDualApiRetryText(text, 12000) : text;
}

function getDualApiCharacterContext({ compact = false } = {}) {
    const context = ctx();
    if (!context) return '';

    if (!context.groupId) {
        const character = context.characters?.[Number(context.characterId)];
        return formatCharacterCardForDualApi(character, { compact });
    }

    const group = context.groups?.find?.(item => String(item.id) === String(context.groupId));
    const memberKeys = new Set((group?.members || []).map(value => String(value)));
    const cards = (context.characters || [])
        .filter(character => {
            const avatar = String(character?.avatar || character?.data?.avatar || '');
            const name = String(character?.name || character?.data?.name || '');
            return memberKeys.has(avatar) || memberKeys.has(name);
        })
        .map(character => formatCharacterCardForDualApi(character, { compact }))
        .filter(Boolean);
    const title = group?.name ? `【当前群聊】\n${group.name}` : '【当前群聊】';
    return [title, ...cards].join('\n\n---\n\n');
}

function getDualApiUserContext({ compact = false } = {}) {
    const context = ctx();
    if (!context) return '（未读取到当前用户身份设定，请勿自行补充。）';
    const name = compactPromptText(context.name1);
    const personaSettings = context.powerUserSettings;
    // SillyTavern persona_description_positions.NONE = 9. Respect explicit opt-out.
    const disabled = Number(personaSettings?.persona_description_position) === 9;
    let description = '';
    if (!disabled) {
        if (typeof personaSettings?.persona_description === 'string') {
            // This is the active editor value, not the library of other personas.
            description = personaSettings.persona_description;
            if (description && typeof context.substituteParams === 'function') {
                try {
                    const expanded = context.substituteParams(description, context.name1, context.name2, undefined, undefined, false);
                    if (typeof expanded === 'string') description = expanded;
                } catch {
                    // Keep the current description if a host macro cannot be expanded.
                }
            }
        } else if (typeof context.getCharacterCardFields === 'function') {
            // Compatibility with hosts exposing persona through the public field getter.
            try {
                const persona = context.getCharacterCardFields()?.persona;
                if (typeof persona === 'string') description = persona;
            } catch {
                // Missing host support must not stop self-check or use a stale persona.
            }
        }
    }
    description = compactPromptText(description);
    if (compact) description = compactDualApiRetryText(description, 12000);
    return [
        '以下是用户扮演的身份，不是AI扮演的角色；请区分双方设定，未提供的信息不要自行补充。',
        name ? `【用户名称】\n${name}` : '',
        disabled ? '（酒馆已将此身份描述设为不发送，本轮不读取该描述。）'
            : description ? `【用户身份描述】\n${description}` : '（当前没有可读取的用户身份描述。）',
    ].filter(Boolean).join('\n\n');
}

function dualApiChatRole(message) {
    const explicit = String(message?.role || '').toLowerCase();
    if (['system', 'user', 'assistant'].includes(explicit)) return explicit;
    if (message?.is_system) return 'system';
    return message?.is_user ? 'user' : 'assistant';
}

function dualApiChatContent(message) {
    const content = message?.mes ?? message?.content ?? '';
    if (Array.isArray(content)) {
        return content.map(part => {
            if (typeof part === 'string') return part;
            return part?.text || part?.content || '';
        }).join('\n').trim();
    }
    return compactPromptText(content);
}

function selectDualApiChat(chat, dual) {
    const source = (Array.isArray(chat) ? clone(chat) : [])
        .map(message => ({ role: dualApiChatRole(message), content: dualApiChatContent(message) }))
        .filter(message => message.content);
    if (!source.length || dual.contextMode === 'all') return source;

    const turns = dual.contextMode === 'custom'
        ? clampNumber(dual.customTurns, 1, 100, 5)
        : 5;
    let currentUserIndex = -1;
    for (let index = source.length - 1; index >= 0; index--) {
        if (source[index].role === 'user') {
            currentUserIndex = index;
            break;
        }
    }

    if (currentUserIndex < 0) {
        return source.slice(-Math.max(1, turns * 2 + 1));
    }

    const previous = source.slice(0, currentUserIndex);
    const previousUserIndices = [];
    previous.forEach((message, index) => {
        if (message.role === 'user') previousUserIndices.push(index);
    });
    const startIndex = previousUserIndices.length > turns
        ? previousUserIndices[previousUserIndices.length - turns]
        : 0;
    return previous.slice(startIndex).concat(source.slice(currentUserIndex));
}

function buildDualApiReferenceContext(references, { compact = false } = {}) {
    if (!references.length) return '（本轮未启用插件参考资料库）';
    return references.map((reference, index) => {
        const config = referenceTypeConfig(reference.type);
        return [
            `<reference index="${index + 1}" id="${escapeXml(reference.id)}" type="${escapeXml(reference.type)}">`,
            `<name>${escapeXml(reference.name || '未命名资料')}</name>`,
            `<category>${escapeXml(config.label)}</category>`,
            `<content>${escapeXml(compact ? compactDualApiRetryText(reference.content, 6000) : reference.content.trim())}</content>`,
            `</reference>`,
        ].join('\n');
    }).join('\n');
}

function buildDualApiTemporaryContext(instructions) {
    if (!instructions.length) return '（本轮未启用快捷指令）';
    return instructions.map((instruction, index) => `${index + 1}. 【${instruction.name}】${instruction.content.trim()}`).join('\n');
}

function getReviewSource(settings = normalizeSettings()) {
    if (!settings?.dualApi?.previousReview) return null;
    const latest = getLatestResult();
    if (!latest || latest.mode !== 'dual_api' || latest.chatId !== getCurrentChatId()) return null;
    const message = ctx()?.chat?.[Number(latest.messageId)];
    if (!message || message.is_user || message.is_system) return null;
    return { latest, message, output: String(message.mes || '').trim() };
}

function extractReviewContent(text) {
    // Only complete outer <content> blocks; never silently fall back to the full reply.
    const source = String(text || '');
    const blocks = [];
    let depth = 0;
    let start = 0;
    for (const match of source.matchAll(/<\/?content(?:\s[^<>]*?)?>/gi)) {
        if (/^<\//.test(match[0])) {
            if (depth && --depth === 0) blocks.push(source.slice(start, match.index).trim());
        } else {
            if (!depth) start = match.index + match[0].length;
            depth++;
        }
    }
    return blocks.filter(Boolean).join('\n\n');
}

function filterReviewChat(chat, reviewSource) {
    if (!reviewSource) return chat;
    const original = reviewSource.message;
    return (Array.isArray(chat) ? chat : []).map(message => {
        if (dualApiChatRole(message) !== 'assistant') return message;
        // ST's outgoing chat is a shallow copy with regex-processed mes. Also support
        // deep copies using its timestamp, without confusing filtered chat indices.
        const sameMessage = message === original
            || (original?.extra && message.extra === original.extra)
            || (original?.send_date && message.send_date === original.send_date && message.name === original.name)
            || (reviewSource.output && dualApiChatContent(message) === reviewSource.output);
        if (!sameMessage) return message;
        const content = extractReviewContent(dualApiChatContent(message))
            || '（上一轮已启用正文过滤，但未找到完整且非空的 <content> 正文；不提供标签外内容。）';
        // Operate only on the outgoing copy, never rewrite the saved chat or main API.
        return { ...message, mes: content, content };
    });
}

function buildPreviousReviewRequest(settings, { compact = false, source = getReviewSource(settings) } = {}) {
    if (!source) return '';
    const contentOnly = Boolean(settings.dualApi.reviewContentOnly);
    const output = contentOnly ? extractReviewContent(source.output) : source.output;
    if (contentOnly && !output) return '';
    const answers = (source.latest.answers || []).map((item, index) => [
        `Q${index + 1}：${item.question || ''}`,
        `A${index + 1}：${compactDualApiRetryText(item.answer || '', compact ? 1200 : 3000)}`,
        item.evidence ? `依据：${compactDualApiRetryText(item.evidence, compact ? 800 : 2000)}` : '',
    ].filter(Boolean).join('\n')).join('\n\n');
    return `
在回答本轮自检前，必须先复盘上一轮。只报告有明确文本依据的疑似问题；不要为了填满格式而虚构问题。
${contentOnly ? '本轮仅复盘 <content> 内的正文，忽略标签外的状态栏、附注等内容；若未提供有效正文，不得猜测，也不得改从其他聊天片段复盘。' : ''}

【上一轮自检】
${answers || '（没有可读取的上一轮自检问答）'}

【上一轮实际正文】
${compactDualApiRetryText(output || '（没有可读取的上一轮正文）', compact ? 6000 : 18000)}
`.trim();
}

function parsePreviousReview(text) {
    const source = normalizeModelXmlText(text).source;
    const open = STSC_REVIEW_OPEN_RE.exec(source);
    if (!open) return null;
    const afterOpen = open.index + open[0].length;
    const tail = source.slice(afterOpen);
    const close = STSC_REVIEW_CLOSE_RE.exec(tail);
    const selfCheck = STSC_CHECK_OPEN_RE.exec(source);
    const innerEnd = close ? afterOpen + close.index : (selfCheck?.index || source.length);
    const inner = source.slice(afterOpen, innerEnd);
    const status = decodeXmlEntities(inner.match(/<status[^>]*>([\s\S]*?)<\/status>/i)?.[1] || '').trim().toLowerCase();
    const issues = [];
    const issueRegex = /<issue\b[^>]*>([\s\S]*?)<\/issue>/gi;
    let match;
    while ((match = issueRegex.exec(inner)) !== null && issues.length < 3) {
        const body = match[1];
        const field = tag => decodeXmlEntities(body.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'))?.[1] || '').trim();
        const description = field('description');
        if (description) issues.push({ id: uid('review'), type: field('type') || '疑似问题', description, evidence: field('evidence'), suggestion: field('suggestion'), selected: false });
    }
    return { timestamp: Date.now(), status: issues.length || status === 'warning' ? 'warning' : 'ok', issues };
}

function selectedRepairDirectives() {
    const issues = getLatestResult()?.previousReview?.issues || [];
    return issues.filter(item => item.selected).map(item => item.suggestion || item.description).filter(Boolean);
}

function buildDualApiMessages(chat, questions, references, temporaryInstructions, settings, { compact = false } = {}) {
    const characterContext = getDualApiCharacterContext({ compact }) || '（没有读取到当前角色卡文本，请主要依据聊天记录、问题与参考资料判断。）';
    const userContext = getDualApiUserContext({ compact });
    const reviewSource = getReviewSource(settings);
    const reviewChat = settings.dualApi.reviewContentOnly && reviewSource
        ? filterReviewChat(chat, reviewSource) : chat;
    const dualForChat = compact
        ? { ...settings.dualApi, contextMode: 'custom', customTurns: Math.min(2, settings.dualApi.customTurns || 2) }
        : settings.dualApi;
    const selectedChat = selectDualApiChat(reviewChat, dualForChat).map(message => compact
        ? { ...message, content: compactDualApiRetryText(message.content, 6000) }
        : message);
    const reviewRequest = buildPreviousReviewRequest(settings, { compact, source: reviewSource });
    const reviewEnabledForThisRun = Boolean(reviewRequest);
    const requiredOutputSchema = reviewEnabledForThisRun
        ? `<stsc_previous_review>\n<status>ok或warning</status>\n<!-- status为warning时最多输出3个issue；ok时不要输出issue -->\n<issue><type>简短类型</type><description>疑似问题</description><evidence>上一轮正文中的具体依据</evidence><suggestion>下一轮自然修复建议</suggestion></issue>\n</stsc_previous_review>\n<stsc_self_check>\n<item id="q1"><answer>可独立执行的最终回答</answer></item>\n<item id="q2"><answer>可独立执行的最终回答</answer><evidence>具体依据</evidence></item>\n</stsc_self_check>`
        : `<stsc_self_check>\n<item id="q1"><answer>可独立执行的最终回答</answer></item>\n<item id="q2"><answer>可独立执行的最终回答</answer><evidence>具体依据</evidence></item>\n</stsc_self_check>`;
    const repairDirectives = selectedRepairDirectives();
    const systemPrompt = `
[墨提斯之镜｜独立自检API]
你是写作前置自检模型。你的唯一任务是为下一步“酒馆主API”完成本轮自检，不得写角色扮演正文、对白、动作描写、状态栏或续写剧情。
${compact ? '这是一次自动精简重试：只读取必要角色信息和最近2轮聊天，请优先快速、完整地输出全部题目。' : ''}

工作要求：
1. 结合角色资料、当前用户身份设定、经过酒馆出站正则处理后的聊天记录、插件参考资料、快捷指令和本轮问题，逐题形成最终写作结论。
2. 每个答案都必须能直接交给另一个没有看到题目背景或资料原文的写作模型执行。
3. 尤其是参考资料库问题，必须明确复述本轮具体该怎样写、必须遵守什么、禁止什么，不得只写“遵照资料”“符合要求”“按上述内容执行”等模糊结论。
4. 不得漏题、合并题目或改变 q1、q2 这类短题号。
5. 对 evidence_required="true" 的问题，必须输出非空的 <evidence>，写明可核对的角色设定、剧情上下文、资料规则或世界观依据。
6. 每个答案只写最终结论，控制在1—3句；依据通常只写1句。不要展开思考过程，避免输出过长而截断。
7. ${reviewEnabledForThisRun ? '必须先完整输出 <stsc_previous_review>，随后输出 <stsc_self_check>；两段都不得省略。' : '只输出 <stsc_self_check>，不得额外输出复盘标签。'}
8. 除下方指定的XML外，不要输出“无需依据／需要依据”等说明文字、Markdown代码围栏或正文。

严格输出格式：
${requiredOutputSchema}

【当前角色资料】
${characterContext}

【当前用户身份设定（User / Persona）】
${userContext}

【本轮启用的插件参考资料库】
${buildDualApiReferenceContext(references, { compact })}

【本轮启用的快捷指令】
${buildDualApiTemporaryContext(temporaryInstructions)}

${repairDirectives.length ? `【用户确认的本轮修复方向】\n${repairDirectives.map((item, index) => `${index + 1}. ${item}`).join('\n')}\n修复必须承认上一轮已经发生，不得生硬重置剧情。` : ''}

${reviewEnabledForThisRun ? `【必须完成的上一轮复盘任务】\n${reviewRequest}` : ''}
`.trim();

    const answerStyleInstruction = settings.dualApi.transformFormat
        ? `回答将被转换为强力执行规范。每个 <answer> 只写可直接执行的结论：不要重复问题、资料库名称或分析过程；优先使用“必须／不得／应当”等明确措辞，控制在 1—3 条完整规则内。<evidence> 只保留最关键依据，通常 1 句，且不要重复答案。`
        : `每个 <answer> 必须完整、明确、自包含，不得只回答“是／否”“会遵照”或使用依赖原文才能理解的模糊指代。`;

    const questionPrompt = `
请现在${reviewEnabledForThisRun ? '先完成上一轮复盘，再完成' : '只完成'}本轮全部自检。回答必须自包含：即使下一步写作模型看不到问题、参考资料原文和你的分析过程，也能仅凭每个 <answer> 准确执行。不得输出正文。
${answerStyleInstruction}

本轮问题：
${buildQuestionXml(questions)}
`.trim();

    return [
        { role: 'system', content: [String(settings.dualApi.preamble || '').trim(), systemPrompt].filter(Boolean).join('\n\n') },
        ...selectedChat,
        { role: 'user', content: questionPrompt },
    ];
}

function isTransientDualApiFailure(error) {
    if (error?.transient === false) return false;
    if (error?.transient === true) return true;
    if (error?.name === 'TypeError') return true;
    return /(?:429|5\d\d|rate.?limit|too many requests|temporar|overload|network|fetch failed|socket|timeout|超时|限流|繁忙|网络)/i.test(String(error?.message || error || ''));
}

function waitForDualApiRetry(milliseconds) {
    return new Promise(resolve => setTimeout(resolve, milliseconds));
}

async function callDualApiSelfCheck(
    { chat, questions, references, temporaryInstructions, settings },
    { compact = false, allowTransientRetry = true } = {},
) {
    const dual = settings.dualApi;
    const endpoint = normalizeEndpoint(dual.endpoint, dual.provider);
    const model = String(dual.model || '').trim();
    if (!endpoint) throw new Error('尚未填写有效的自检API接口地址。');
    if (!model) throw new Error('尚未填写自检模型。请先在设置页手动填写或选择模型，然后保存。');

    const context = ctx();
    const configuredTimeout = normalizeDualApiTimeout(dual.timeoutSeconds);
    const maxAttempts = allowTransientRetry && dual.retryTransient ? 2 : 1;
    let lastError = null;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const retrying = attempt > 0;
        const attemptCompact = compact || retrying;
        const attemptTimeoutSeconds = configuredTimeout;
        const controller = new AbortController();
        const startedAt = Date.now();
        const streaming = dual.stream !== false;
        const totalSeconds = attemptTimeoutSeconds * 3;
        const watchdog = createGenerationWatchdog({
            controller, timeoutMs: attemptTimeoutSeconds * 1000, streaming,
            page: globalThis.document, now: () => Date.now(), setTimer: setTimeout, clearTimer: clearTimeout,
        });

        try {
            const headers = {
                'Content-Type': 'application/json',
                ...(context?.getRequestHeaders?.() || {}),
            };
            const messages = buildDualApiMessages(chat, questions, references, temporaryInstructions, settings, { compact: attemptCompact });
            const payload = await requestProvider('generate', buildGenerationRequest({ ...dual, stream: streaming }, messages), {
                headers,
                signal: controller.signal,
                onActivity: streaming ? watchdog.activity : undefined,
            });
            const text = readGenerationText(payload);
            return { text, attempts: attempt + 1, compact: attemptCompact };
        } catch (caught) {
            watchdog.dispose();
            let error = caught instanceof Error ? caught : new Error(String(caught || '未知错误'));
            if ((error.name === 'AbortError' && watchdog.kind === 'background')
                || (watchdog.wasBackgrounded && (error.name === 'TypeError' || error.code === 'stream_incomplete' || (!error.code && /网络|连接|network|fetch|socket/i.test(error.message))))) {
                error = new Error(watchdog.kind === 'background'
                    ? '自检API在后台等待已达到10分钟保护上限，本轮没有取得完整结果。请回到酒馆前台后手动重试。'
                    : '本轮切到过后台，随后自检连接中断；可能与系统暂停网页或网络变化有关，不能仅凭此确定原因。请保持酒馆在前台后重试。');
                error.code = 'background_interrupted';
                // Do not silently issue another paid request after a suspended tab.
                error.transient = false;
            } else if (error.name === 'AbortError') {
                error = new Error(watchdog.kind === 'total'
                    ? `自检API已达到${totalSeconds}秒流式总等待上限，已超时。`
                    : `自检API${streaming ? '连续未收到数据' : '等待'}超过${attemptTimeoutSeconds}秒，已超时。`);
                error.code = 'timeout';
                error.transient = true;
            } else if (error.name === 'TypeError') {
                error.transient = true;
            }
            error.elapsedMs = Date.now() - startedAt;
            error.attempts = attempt + 1;
            lastError = error;

            if (attempt + 1 >= maxAttempts || !isTransientDualApiFailure(error)) break;
            await waitForDualApiRetry(error.httpStatus === 429 ? 1500 : 800);
        } finally {
            watchdog.dispose();
        }
    }

    throw lastError || new Error('自检API调用失败。');
}

function dualApiAnswerRows(questions, parsed) {
    const answerMap = new Map((parsed?.answers || []).map(answer => [answer.id, answer]));
    return questions.map((question, index) => {
        const answer = answerMap.get(question.id) || {};
        return {
            index: index + 1,
            id: question.id,
            question: question.text,
            answer: compactPromptText(answer.answer),
            evidence: compactPromptText(answer.evidence),
        };
    });
}

function buildDualApiRawInjection(questions, parsed) {
    const rows = dualApiAnswerRows(questions, parsed).filter(row => row.answer);
    if (!rows.length) return '';
    const partial = !dualParsedIsComplete(parsed, questions);

    const content = rows.map(row => [
        `Q${row.index}：${row.question}`,
        `A${row.index}：${row.answer}`,
        row.evidence ? `A${row.index}依据：${row.evidence}` : '',
    ].filter(Boolean).join('\n')).join('\n\n');

    return `
[墨提斯之镜｜${partial ? '本轮已取得的独立自检结论（部分）' : '本轮已完成独立自检'}]
以下内容是我在生成正文前已经取得的本轮自检结论。接下来必须依据这些结论继续写作，不得忽略、否定或绕过；不要在最终回复中重复、解释或展示自检内容。
${partial ? '这里只包含已有答案。未列出的检查尚未完成，缺失的依据也未提供；不能当作全部检查通过，不要凭空补写自检答案或依据。' : ''}

输出边界：保留模型原有思考设置和预设原有流程，本插件不要求新增或展开内部推理，也不要求跳过已有流程。若预设原本有可见推理标签，保留原有开头与流程，正常闭合后再交付正文；正文放在这些标签之外。

${content}

现在依据以上结论，按照当前角色卡、酒馆预设、世界观和用户最后一条消息生成最终正文。
`.trim();
}

function yamlQuoted(value) {
    return JSON.stringify(compactPromptText(value));
}

function buildDualApiContractInjection(questions, parsed) {
    const rows = dualApiAnswerRows(questions, parsed).filter(row => row.answer);
    if (!rows.length) return '';

    const rules = rows.map(row => [
        `    - instruction: ${yamlQuoted(row.answer)}`,
        row.evidence ? `      basis: ${yamlQuoted(row.evidence)}` : '',
    ].filter(Boolean).join('\n')).join('\n');

    return `
[墨提斯之镜｜本轮写作执行规范]
以下YAML是本轮正文必须执行的内部规范。不得冲突、弱化或绕过；不得在最终回复中复述、解释或暴露这份规范。
${!dualParsedIsComplete(parsed, questions) ? '这里只转换已有答案，未答项不视为检查通过；不要凭空补写自检答案或缺失依据。' : ''}
STSC_EXECUTION_CONTRACT:
  priority: mandatory
  disclosure: forbidden
  output_boundary:
    preserve_existing_reasoning_configuration: true
    preserve_existing_preset_flow: true
    close_visible_reasoning_before_final: true
    final_visible_response_outside_reasoning: true
  rules:
${rules}
`.trim();
}

function applyDualApiMainPrompt(questions, parsed, rawCheck, settings) {
    const transform = Boolean(settings.dualApi.transformFormat);
    let text = transform
        ? buildDualApiContractInjection(questions, parsed)
        : buildDualApiRawInjection(questions, parsed);
    const repairs = selectedRepairDirectives();
    if (repairs.length) {
        text += `\n\n<stsc_repair_directives>\n以下是用户确认需要在本轮自然修复的问题。必须承认已经发生的剧情，不得重写或生硬重置上一轮。\n${repairs.map(item => `<repair>${wrapXmlCdata(item)}</repair>`).join('\n')}\n</stsc_repair_directives>`;
    }

    if (!text) {
        clearRuntimePrompt('stsc_dual_main');
        return;
    }

    setRuntimePrompt('stsc_dual_main', text, {
        position: 'chat',
        depth: 0,
        role: transform ? 'system' : 'assistant',
    });
}

function dualApiFailureMessage(error) {
    const raw = compactPromptText(error?.message || error || '没有收到具体原因');
    const status = Number(error?.httpStatus) || Number(raw.match(/HTTP\s*(\d{3})/i)?.[1]) || 0;
    const seconds = Number.isFinite(error?.elapsedMs) ? Math.max(1, Math.round(error.elapsedMs / 1000)) : 0;
    const retried = Number(error?.attempts) > 1 || /已自动.*重试|精简重试(?:后|失败)/.test(raw);
    let message = '';

    if (['empty', 'content_blocked', 'output_limit', 'stream_incomplete', 'stream_format', 'stream_unsupported', 'timeout', 'background_interrupted'].includes(error?.code)) {
        message = raw;
    } else if (error?.code === 'provider' && status === 200) {
        message = '接口返回了200，但结果中包含错误，未取得自检答案；这不能直接判断为密钥错误。';
    } else if (/格式不完整|识别到\s*\d+\/\d+|缺少回答|必要依据/.test(raw)) {
        message = '自检API有返回内容，但题目没有答全，或缺少必须提供的依据。';
    } else if (/超时|timeout|timed out|AbortError|超过\s*\d+\s*秒/i.test(raw)) {
        message = `等待自检API${seconds ? `约 ${seconds} 秒` : '很久'}仍没有收到回答，通常是接口太慢或网络不稳定。`;
    } else if (error?.code === 'auth' || status === 401 || status === 403 || (!error?.code && /密钥|认证|授权|unauthori|forbidden/i.test(raw))) {
        message = `自检API拒绝了请求${status ? `（返回 ${status}）` : ''}，通常是API密钥错误、已经失效，或账号没有使用该模型的权限。`;
    } else if (status === 404) {
        message = '没有找到自检API地址（返回 404），请检查接口地址是否填对，以及地址末尾是否需要 /v1。';
    } else if (status === 429 || /限流|请求过多|rate.?limit|quota|额度/i.test(raw)) {
        message = '自检API暂时拒绝了请求（返回 429），通常是请求太频繁、并发过高或账号额度不足。';
    } else if (status >= 500 || /bad gateway|service unavailable|gateway timeout/i.test(raw)) {
        message = `自检API服务端出错${status ? `（返回 ${status}）` : ''}，不是插件格式问题；可以稍后重试或更换接口线路。`;
    } else if (/Failed to fetch|NetworkError|fetch failed|network|ECONN|ENOTFOUND|连接失败/i.test(raw)) {
        message = '没有连接上自检API，请检查网络、接口地址以及反向代理是否可用。';
    } else if (/model|模型/i.test(raw)) {
        message = `自检API没有接受当前模型设置。请重新获取模型列表并确认所选模型仍然可用。原始提示：${raw}`;
    } else {
        message = `自检API没有成功完成请求。接口给出的提示是：${raw}`;
    }

    const retryNote = '插件已经自动精简内容并重试过一次，仍然没有成功。';
    if (retried && !message.includes(retryNote)) message += ` ${retryNote}`;
    return message;
}

function dualParsedMissingRequirements(parsed, questions) {
    const answerMap = new Map((parsed?.answers || []).map(answer => [answer.id, answer]));
    return questions.filter(question => {
        const answer = answerMap.get(question.id);
        if (!answer?.answer?.trim()) return true;
        return Boolean(question.requireEvidence && !answer.evidence?.trim());
    });
}

function dualParsedIsComplete(parsed, questions) {
    return Boolean(questions.length && dualParsedMissingRequirements(parsed, questions).length === 0);
}

function dualParsedHasAnswers(parsed) {
    return Boolean((parsed?.answers || []).some(answer => answer.answer?.trim()));
}

function dualNoAnswersError(attempts = 1) {
    return Object.assign(new Error('自检API没有返回任何可识别的自检答案。本轮没有可用答案，不是仅有部分题目漏答。'), {
        code: 'empty', transient: false, attempts,
    });
}

async function saveLatestResult(result) {
    const context = ctx();
    if (!context?.chatMetadata) return;
    context.chatMetadata[STSC_CHAT_META_KEY] = result;
    try {
        context.saveMetadataDebounced?.();
    } catch (error) {
        console.warn('[STSC] 保存聊天自检元数据失败：', error);
    }
}

function getLatestResult() {
    return ctx()?.chatMetadata?.[STSC_CHAT_META_KEY] || null;
}

function latestHasUnreadIssue(latest = getLatestResult()) {
    return Boolean(latest && ['missing', 'format_error', 'dual_partial'].includes(latest.status) && latest.issueViewed !== true);
}

async function markLatestIssueViewed() {
    const latest = getLatestResult();
    if (!latest || !['missing', 'format_error', 'dual_partial'].includes(latest.status) || latest.issueViewed === true) return;
    latest.issueViewed = true;
    $('#stsc_floating_badge').addClass('stsc-hidden');
    await saveLatestResult(latest);
}

function normalizeModelXmlText(text) {
    const original = String(text ?? '');
    const containsPluginProtocol = /<\/?stsc_(?:self_check|previous_review|response)\b/i.test(original)
        || /&lt;\s*\/?\s*stsc_(?:self_check|previous_review|response)\b/i.test(original);
    // 普通Markdown代码块属于用户正文。只有插件协议确实位于整段围栏内时，才移除外层围栏以兼容模型输出。
    let source = original;
    if (containsPluginProtocol) {
        const trimmed = original.trim();
        const opening = /^(`{3,})[ \t]*(?:xml)?[ \t]*(?:\r\n|\n|\r)/i.exec(trimmed);
        if (opening) {
            const inner = trimmed.slice(opening[0].length);
            // The FIRST matching closing line must end the entire response.
            // Otherwise these fences belong to ordinary body blocks, not one outer wrapper.
            const closing = new RegExp('^[ \\t]*`{' + opening[1].length + ',}[ \\t]*(?=\\r?$)', 'm').exec(inner);
            if (closing && !inner.slice(closing.index + closing[0].length).trim()) {
                source = inner.slice(0, closing.index).trim();
            }
        }
    }
    let decodedOuterXml = false;
    if (!STSC_CHECK_OPEN_RE.test(source) && /&lt;\s*stsc_self_check\b/i.test(source)) {
        source = decodeXmlEntities(source).trim();
        decodedOuterXml = true;
    }
    return { source, decodedOuterXml };
}

function readItemAttribute(attributes, name) {
    const match = String(attributes || '').match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>]+))`, 'i'));
    return decodeXmlEntities(match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim();
}

function parseItems(checkInner) {
    const items = [];
    const itemRegex = /<item\b([^>]*)>([\s\S]*?)<\/item>/gi;
    let match;
    while ((match = itemRegex.exec(checkInner)) !== null) {
        const attributes = match[1];
        const id = readItemAttribute(attributes, 'id');
        const index = Number.parseInt(readItemAttribute(attributes, 'index'), 10) || 0;
        const itemBody = match[2];
        const answerMatch = itemBody.match(/<answer\b[^>]*>([\s\S]*?)<\/answer>/i);
        const evidenceMatch = itemBody.match(/<evidence\b[^>]*>([\s\S]*?)<\/evidence>/i);
        const answer = decodeXmlEntities(answerMatch?.[1] ?? '').trim();
        const evidence = decodeXmlEntities(evidenceMatch?.[1] ?? '').trim();
        items.push({ id, index, answer, evidence });
    }
    return items;
}

function unwrapResponse(text) {
    // 兼容极早期版本的 <stsc_response> 标签，但绝不删除标签之前的内容。
    const source = String(text ?? '');
    const open = STSC_RESPONSE_OPEN_RE.exec(source);
    if (!open) return source.trim();

    const afterOpenStart = open.index + open[0].length;
    const afterOpen = source.slice(afterOpenStart);
    const close = STSC_RESPONSE_CLOSE_RE.exec(afterOpen);
    if (!close) return source.trim();

    const closeEnd = afterOpenStart + close.index + close[0].length;
    return `${source.slice(0, open.index)}${source.slice(afterOpenStart, afterOpenStart + close.index)}${source.slice(closeEnd)}`.trim();
}

function removeSelfCheckBlocks(text) {
    const source = String(text ?? '');
    // 只删除完整闭合的插件自检块。标签前后的 thinking、reasoning、正文及其他自定义格式全部原样保留。
    return source
        .replace(/<stsc_self_check\b[^>]*>[\s\S]*?<\/stsc_self_check>/gi, '')
        .trim();
}

function unmatchedVisibleReasoningTags(text) {
    const stack = [];
    const tagPattern = /<\/?(think|thinking|reasoning|analysis)\b[^>]*>/gi;
    for (const match of String(text ?? '').matchAll(tagPattern)) {
        const rawTag = match[0];
        const tag = match[1].toLowerCase();
        if (/^<\//.test(rawTag)) {
            const matchingOpen = stack.lastIndexOf(tag);
            if (matchingOpen >= 0) stack.splice(matchingOpen, 1);
        } else if (!/\/\s*>$/.test(rawTag)) {
            stack.push(tag);
        }
    }
    return stack;
}

function removeFirstOrphanReasoningClose(text, tag) {
    const source = String(text ?? '');
    const tagPattern = new RegExp(`<\\/?${tag}\\b[^>]*>`, 'gi');
    let nestedDepth = 0;
    let match;
    while ((match = tagPattern.exec(source)) !== null) {
        const rawTag = match[0];
        if (/^<\//.test(rawTag)) {
            if (nestedDepth === 0) {
                return `${source.slice(0, match.index)}${source.slice(match.index + rawTag.length)}`;
            }
            nestedDepth -= 1;
        } else if (!/\/\s*>$/.test(rawTag)) {
            nestedDepth += 1;
        }
    }
    return source;
}

function repairReasoningBoundaryAroundSelfCheck(text) {
    const source = String(text ?? '');
    const openMatch = STSC_CHECK_OPEN_RE.exec(source);
    if (!openMatch) return { text: source, repairedTags: [] };

    const afterOpenStart = openMatch.index + openMatch[0].length;
    const afterOpen = source.slice(afterOpenStart);
    const closeMatch = STSC_CHECK_CLOSE_RE.exec(afterOpen);
    if (!closeMatch) return { text: source, repairedTags: [] };

    const closeEnd = afterOpenStart + closeMatch.index + closeMatch[0].length;
    const prefix = source.slice(0, openMatch.index);
    const selfCheckBlock = source.slice(openMatch.index, closeEnd);
    let suffix = source.slice(closeEnd);
    const activeTags = unmatchedVisibleReasoningTags(prefix);
    if (!activeTags.length) return { text: source, repairedTags: [] };

    const closingOrder = activeTags.slice().reverse();
    for (const tag of closingOrder) suffix = removeFirstOrphanReasoningClose(suffix, tag);
    const boundary = `${prefix && !/\s$/.test(prefix) ? '\n' : ''}${closingOrder.map(tag => `</${tag}>`).join('\n')}\n`;
    return {
        text: `${prefix}${boundary}${selfCheckBlock}${suffix}`,
        repairedTags: [...new Set(closingOrder)],
    };
}

function visibleResponseReasoningWrapper(text) {
    const source = String(text ?? '').trim();
    const openMatch = /^<(think|thinking|reasoning|analysis)\b[^>]*>/i.exec(source);
    if (!openMatch) return '';

    const tag = openMatch[1].toLowerCase();
    const tagPattern = new RegExp(`<\\/?${tag}\\b[^>]*>`, 'ig');
    let depth = 0;
    let match;
    while ((match = tagPattern.exec(source)) !== null) {
        if (/^<\//.test(match[0])) {
            depth -= 1;
            if (depth === 0) {
                return source.slice(match.index + match[0].length).trim() ? '' : tag;
            }
        } else if (!/\/\s*>$/.test(match[0])) {
            depth += 1;
        }
    }
    return tag;
}

function extractVisibleBody(text) {
    // 自检标签未闭合时不做破坏性裁切，避免误吞原生思维链或后续正文。
    return removeSelfCheckBlocks(text);
}

function parseModelOutput(text, expectedQuestions = []) {
    const normalized = normalizeModelXmlText(text);
    const reasoningBoundaryRepair = repairReasoningBoundaryAroundSelfCheck(normalized.source);
    const source = reasoningBoundaryRepair.text;
    const openMatch = STSC_CHECK_OPEN_RE.exec(source);
    const closeMatch = STSC_CHECK_CLOSE_RE.exec(source);
    const result = {
        status: 'missing',
        formatIssues: [],
        recoveryNotes: [],
        rawCheck: '',
        body: extractVisibleBody(source),
        items: [],
        answers: [],
        repaired: false,
    };

    if (!openMatch) {
        result.formatIssues.push('完全没有输出 <stsc_self_check>。');
        return result;
    }

    const innerStart = openMatch.index + openMatch[0].length;
    const hasUsableClose = Boolean(closeMatch && closeMatch.index >= openMatch.index);
    const innerEnd = hasUsableClose ? closeMatch.index : source.length;
    const inner = source.slice(innerStart, innerEnd).trim();
    if (!hasUsableClose) {
        result.repaired = true;
        result.recoveryNotes.push('自检结束标签缺失，插件已按返回文本末尾自动补全并继续解析。');
    }
    if (normalized.decodedOuterXml) {
        result.repaired = true;
        result.recoveryNotes.push('自检XML被转义，插件已自动还原后解析。');
    }
    if (reasoningBoundaryRepair.repairedTags.length) {
        result.repaired = true;
        result.recoveryNotes.push('AI把正文错误包在思维链标签内，插件已在自检开始前闭合推理区，并把正文保留在思维链外。');
    }
    result.rawCheck = inner;
    result.items = parseItems(inner);
    // 仅精准移除 <stsc_self_check>…</stsc_self_check>，保留它之前的原生 thinking / reasoning 与之后的正文。
    result.body = extractVisibleBody(source);

    const usedItems = new Set();
    let usedOrderFallback = false;
    // Reserve explicitly numbered items before positional recovery: q3 must not
    // be consumed by a missing q2 merely because q3 is the second returned item.
    const itemTargets = result.items.map(item => {
        const id = String(item.id || '').toLowerCase();
        const exact = id ? expectedQuestions.findIndex(question => String(question.id || '').toLowerCase() === id) : -1;
        if (exact >= 0) return exact;
        const numbered = id.match(/^q?([1-9]\d*)$/);
        const number = numbered ? Number(numbered[1]) : item.index;
        return number >= 1 && number <= expectedQuestions.length ? number - 1 : -1;
    });
    result.answers = expectedQuestions.map((question, questionIndex) => {
        let itemIndex = itemTargets.findIndex((target, index) => !usedItems.has(index) && target === questionIndex);
        if (itemIndex < 0 && result.items[questionIndex] && !usedItems.has(questionIndex) && itemTargets[questionIndex] < 0) {
            itemIndex = questionIndex;
            usedOrderFallback = true;
        }
        const item = itemIndex >= 0 ? result.items[itemIndex] : {};
        if (itemIndex >= 0) usedItems.add(itemIndex);
        return {
            id: question.id,
            question: question.text,
            source: question.source || '',
            type: question.type || 'open',
            requireEvidence: Boolean(question.requireEvidence),
            answer: item.answer || '',
            evidence: item.evidence || '',
        };
    });
    if (usedOrderFallback) {
        result.repaired = true;
        result.recoveryNotes.push('部分题号与预期不一致，插件已按输出顺序恢复对应关系。');
    }

    for (const answer of result.answers) {
        if (!answer.answer.trim()) {
            result.formatIssues.push(`缺少问题“${answer.question}”的回答。`);
        }
        if (answer.type === 'boolean' && answer.answer.trim() && !/^(是|否)(?:[，。；：:、\s]|$)/.test(answer.answer.trim())) {
            result.formatIssues.push(`判断题“${answer.question}”的回答没有以“是”或“否”开头。`);
        }
        if (answer.requireEvidence && !answer.evidence.trim()) {
            result.formatIssues.push(`问题“${answer.question}”已勾选需要依据，但AI没有输出独立的<evidence>依据。`);
        }
    }

    if (result.items.length !== expectedQuestions.length) {
        result.formatIssues.push(`应回答 ${expectedQuestions.length} 题，实际识别到 ${result.items.length} 题。`);
    }

    const reasoningWrapper = visibleResponseReasoningWrapper(result.body);
    if (reasoningWrapper) {
        result.formatIssues.push(`最终正文仍被 <${reasoningWrapper}> 推理标签包裹；插件无法安全判断标签内部的正文起点，因此没有强行删除内容。`);
    }

    result.status = result.formatIssues.length ? 'format_error' : (result.repaired ? 'recovered' : 'ok');
    return result;
}

function resolveMessageId(data) {
    const context = ctx();
    if (typeof data === 'number') return data;
    if (typeof data === 'string' && /^\d+$/.test(data)) return Number(data);
    if (data && typeof data === 'object') {
        const candidate = data.messageId ?? data.message_id ?? data.id ?? data.mesId;
        if (candidate !== undefined && /^\d+$/.test(String(candidate))) return Number(candidate);
    }
    return Math.max(0, (context?.chat?.length || 1) - 1);
}

function updateMessageText(message, body) {
    // 只改写可见正文文本，不读取、不覆盖 message.extra.reasoning 或各 swipe 的 reasoning 数据。
    message.mes = body;
    if (Array.isArray(message.swipes) && Number.isInteger(message.swipe_id) && message.swipes[message.swipe_id] !== undefined) {
        message.swipes[message.swipe_id] = body;
    }
}

function refreshMessageDom(messageId, message) {
    const context = ctx();
    const id = Number(messageId);
    try {
        context?.updateMessageBlock?.(id, message);
    } catch (error) {
        console.warn('[STSC] 刷新已剥离自检的正文失败：', error);
    }
}

function makeLatestResult({ parsed, questions, mode, messageId, rawOverride = '', statusOverride = '' }) {
    const entity = getCurrentEntity();
    const boundPreset = getBoundPreset();
    const settings = normalizeSettings();

    const status = statusOverride || parsed.status;
    return {
        version: STSC_VERSION,
        timestamp: Date.now(),
        chatId: getCurrentChatId(),
        messageId,
        characterKey: entity.key,
        characterName: entity.name,
        mode,
        status,
        issueViewed: !['missing', 'format_error', 'dual_partial'].includes(status),
        formatIssues: parsed.formatIssues || [],
        recoveryNotes: parsed.recoveryNotes || [],
        rawCheck: rawOverride || parsed.rawCheck || '',
        answers: parsed.answers || [],
        expectedCount: questions.length,
        answeredCount: (parsed.answers || []).filter(x => x.answer?.trim()).length,
        generalPresetName: settings.generalEnabled ? getPresetById(settings.generalPresetId)?.name || '' : '',
        characterPresetName: settings.characterEnabled ? boundPreset?.name || '' : '',
    };
}

function statusText(status) {
    return {
        ok: '自检完整',
        format_error: '本轮自检格式有误',
        missing: '本轮AI未输出自检问答',
        strict_ok: '双阶段自检已完成',
        dual_ok: '双API自检已完成',
        dual_partial: '双API自检部分完成',
        recovered: '自检格式已自动修复',
    }[status] || '暂无状态';
}

function statusIcon(status) {
    return {
        ok: '✓',
        strict_ok: '✓',
        dual_ok: '✓',
        dual_partial: '⚠',
        recovered: '✓',
        format_error: '⚠',
        missing: '!',
    }[status] || '○';
}

function statusClass(status) {
    if (status === 'ok' || status === 'strict_ok' || status === 'dual_ok' || status === 'recovered') return 'stsc-status-ok';
    if (status === 'format_error' || status === 'dual_partial') return 'stsc-status-warning';
    if (status === 'missing') return 'stsc-status-error';
    return '';
}

async function handleMessageReceived(data) {
    if (internalQuietActive) return;
    // 角色卡导入、聊天载入和其他扩展也可能触发 MESSAGE_RECEIVED。
    // 本插件只处理由自身拦截器建立 pendingRun 的生成，避免改写外部导入的开场白或历史消息。
    const run = pendingRun;
    if (!run) return;

    const settings = normalizeSettings();
    if (!settings?.enabled) {
        // 插件关闭时不读取、不解析、不改写任何AI回复，也不生成缺失/格式错误提示。
        pendingRun = null;
        clearRuntimePrompts();
        return;
    }

    const context = ctx();
    if (!context?.chat?.length) return;

    const messageId = resolveMessageId(data);
    const message = context.chat[messageId];
    if (!message || message.is_user || message.is_system) return;

    if (messageId < run.targetMessageFloor) return;
    const questions = run.questions || [];
    const mode = run.mode || 'single';
    const rawText = message.mes || '';
    let parsed;
    let latest;

    if (mode === 'dual_api' && run?.dualCheck) {
        const mainParsed = parseModelOutput(rawText, []);
        const body = mainParsed.status === 'missing' ? String(rawText ?? '').trim() : mainParsed.body;
        updateMessageText(message, body);

        const checkParsed = run.dualParsed || parseModelOutput(run.dualCheck, questions);
        const dualStatus = checkParsed.status === 'ok' ? 'dual_ok' : checkParsed.status;
        latest = makeLatestResult({
            parsed: checkParsed,
            questions,
            mode,
            messageId,
            rawOverride: checkParsed.rawCheck || run.dualCheck,
            statusOverride: dualStatus,
        });
        latest.previousReview = run.previousReview || null;
        const mainReasoningWrapper = visibleResponseReasoningWrapper(body);
        if (mainReasoningWrapper) {
            latest.formatIssues.push(`酒馆主API把整段可见回复放进了 <${mainReasoningWrapper}> 思维链标签；插件无法安全判断正文起点，因此没有强行删除内容。`);
            latest.status = 'format_error';
            latest.issueViewed = false;
        }
        if (mainParsed.status !== 'missing') {
            latest.formatIssues.push('酒馆主API意外重复输出了自检内容，插件已自动移除。');
            if (latest.status === 'dual_ok') latest.status = 'format_error';
            latest.issueViewed = false;
        }
    } else {
        parsed = parseModelOutput(rawText, questions);
        updateMessageText(message, parsed.body);
        latest = makeLatestResult({ parsed, questions, mode: 'single', messageId });
    }

    // Receiving a result and persisting the chat are separate phases. Claim
    // this run before any asynchronous work so the end timer/duplicate events
    // cannot mistake slow saving for a missing AI message. Release only our run;
    // an older save completion must never clear a newly started generation.
    if (pendingRun === run) {
        pendingRun = null;
        clearRuntimePrompts();
    }
    refreshMessageDom(messageId, message);
    await saveLatestResult(latest);
    addGenerationResultLog(latest, message.mes || '');

    try {
        await context.saveChat?.();
    } catch (error) {
        console.warn('[STSC] 保存已剥离自检的正文失败：', error);
        const character = runtimeCharacterLabel(latest);
        addRuntimeLog('warning', '聊天保存', `${character}：本轮AI消息已收到，但保存聊天未成功。`, '这是聊天保存环节的问题，与前面的生成和自检检测结果分开判断。请保留当前页面，检查酒馆服务与网络，并在确认聊天已保存前避免刷新或关闭页面；无需仅因保存失败重新生成。', [8]);
    }

    renderAll();
}

function removeLegacyMessageBadges() {
    // v0.2.4：格式错误只在悬浮按钮上提示，不再往正文楼层插入任何标记。
    $('.stsc-message-badge').remove();
}

function runMatchesCurrentChat(run) {
    const context = ctx();
    return (!run.chatRef || run.chatRef === context?.chat)
        && (!run.chatId || run.chatId === getCurrentChatId());
}

function mainStreamStillRunning() {
    const stream = ctx()?.streamingProcessor;
    return Boolean(stream && !skipGenerationType(stream.type) && stream.isFinished === false
        && stream.isStopped !== true && stream.abortController?.signal?.aborted !== true);
}

function findEndedRunMessage(run) {
    const context = ctx();
    // Recovery needs a start-time snapshot. Never scan arbitrary historical
    // messages or another chat merely because a global end event was emitted.
    if (!run.chatRef || !runMatchesCurrentChat(run)) return null;
    for (let id = run.targetMessageFloor; id < context.chat.length; id++) {
        const message = context.chat[id];
        if (!message || message.is_user || message.is_system || !String(message.mes || '').trim()) continue;
        const baseline = run.targetBaseline;
        if (baseline && id === run.targetMessageFloor && message.mes === baseline.text
            && message.gen_started === baseline.genStarted) continue;
        const started = message.gen_started ? new Date(message.gen_started).getTime() : NaN;
        if (Number.isFinite(started) && started < run.startedAt - 1000) continue;
        return id;
    }
    return null;
}

async function checkEndedRun(run, finalCheck = false) {
    if (pendingRun !== run) return;
    if (!runMatchesCurrentChat(run)) { pendingRun = null; return; }
    if (!normalizeSettings()?.enabled) { pendingRun = null; clearRuntimePrompts(); return; }
    if (dualApiBusy || internalQuietActive || mainStreamStillRunning()) { run.endCheckScheduled = false; return; }
    clearRuntimePrompts();
    const messageId = findEndedRunMessage(run);
    if (messageId !== null) {
        try {
            await handleMessageReceived(messageId);
        } catch (error) {
            console.warn('[STSC] 回查已结束消息时处理失败：', error);
            addRuntimeLog('warning', '本轮结果', '已找到本轮AI消息，但插件处理结果时出现异常。', '请保留现有正文并检查酒馆控制台；这不等于AI没有输出，不会自动重新请求API。', [8]);
        }
        return;
    }
    if (!finalCheck) {
        setTimeout(() => void checkEndedRun(run, true), 30000);
        return;
    }
    if (run.endNoticeLogged) return;
    run.endNoticeLogged = true;
    const character = runtimeCharacterLabel({ characterName: run.characterName || '' });
    const mode = run.mode === 'dual_api' ? '双API' : '单API';
    addRuntimeLog('warning', '本轮结果', `${character}：生成结束后暂未收到本轮AI消息通知，也未找到可确认的本轮回复。`, `本轮使用${mode}模式，结果尚未确认，不等于API没有输出。已保留迟到通知的接收机会；若聊天中已有正文，不要仅凭此提示反复重生成。若确实没有新正文，请检查主API和酒馆控制台。`, [8]);
    // Keep the same run eligible for a genuinely late notification. A new
    // generation/stop replaces it; this timeout must not destroy valid results.
}

function onGenerationEnded() {
    const run = pendingRun;
    if (!run) { if (!dualApiBusy) clearRuntimePrompts(); return; }
    if (dualApiBusy || run.endCheckScheduled || run.endNoticeLogged) return;
    run.endCheckScheduled = true;
    setTimeout(() => void checkEndedRun(run), 5000);
}

function onGenerationStopped() {
    clearRuntimePrompts();
    if (pendingRun) {
        const character = runtimeCharacterLabel({ characterName: pendingRun.characterName || '' });
        addRuntimeLog('warning', '本轮结果', `${character}：本轮生成在完成前被停止，没有形成完整结果。`, '手动停止可以忽略；否则请检查主API连接。手机切后台或锁屏也可能暂停网页、断开连接，请保持酒馆在前台后重试。');
    }
    pendingRun = null;
    dualApiBusy = false;
}

function skipGenerationType(type) {
    const value = String(type || '').toLowerCase();
    return value === 'quiet' || value === 'dryrun' || value === 'dry_run';
}

globalThis.sillyTavernSelfCheckInterceptor = async function (_chat, _contextSize, abort, type) {
    const settings = normalizeSettings();
    if (!settings?.enabled || skipGenerationType(type)) return;

    const context = ctx();
    const questions = getActiveQuestions(settings);
    const references = getActiveReferences(settings);
    const temporaryInstructions = getSelectedTemporaryInstructions({ consume: true });

    clearRuntimePrompts();
    applyReferencePrompts(references);
    applyTemporaryPrompt(temporaryInstructions, settings.injection);

    if (!questions.length) {
        pendingRun = null;
        return;
    }

    const lastMessageId = Math.max(0, (context.chat?.length || 1) - 1);
    const lastMessage = context.chat?.[lastMessageId];
    // 普通发送时，AI消息会出现在当前用户消息之后；重生成/续写时则复用最后一条AI消息。
    const targetMessageFloor = lastMessage && !lastMessage.is_user && !lastMessage.is_system
        ? lastMessageId
        : (context.chat?.length || 0);

    pendingRun = {
        mode: settings.mode,
        questions: clone(questions),
        characterName: getCurrentEntity()?.name || '',
        startedAt: Date.now(),
        generationType: type,
        dualCheck: '',
        dualParsed: null,
        previousReview: null,
        targetMessageFloor,
        chatRef: context.chat,
        chatId: getCurrentChatId(),
        targetBaseline: lastMessage && !lastMessage.is_user && !lastMessage.is_system ? {
            text: lastMessage.mes, genStarted: lastMessage.gen_started,
        } : null,
    };

    if (settings.mode === 'dual_api') {
        if (dualApiBusy) {
            abort?.(true);
            pendingRun = null;
            toastr.warning('上一轮独立自检仍在处理中，请稍后再试。', '墨提斯之镜');
            return;
        }
        dualApiBusy = true;
        try {
            const dualQuestions = getDualApiQuestions(settings);
            const reviewSource = getReviewSource(settings);
            const reviewContentMissing = Boolean(reviewSource && settings.dualApi.reviewContentOnly && !extractReviewContent(reviewSource.output));
            const reviewExpected = Boolean(reviewSource) && !reviewContentMissing;
            pendingRun.questions = clone(dualQuestions);
            const initialResponse = await callDualApiSelfCheck({
                chat: _chat,
                questions: dualQuestions,
                references,
                temporaryInstructions,
                settings,
            });
            let rawCheck = initialResponse.text;
            let dualParsed = parseModelOutput(rawCheck, dualQuestions);
            let previousReview = parsePreviousReview(rawCheck);
            const initialSelfCheckUsable = dualParsedHasAnswers(dualParsed);
            const initialReviewMissing = reviewExpected && !previousReview;

            // Missing questions/evidence are now displayable partial results,
            // not a reason to retry, stop, or fall back to the single API.
            if ((!initialSelfCheckUsable || initialReviewMissing) && settings.dualApi.retryTransient && initialResponse.attempts === 1) {
                try {
                    const retryResponse = await callDualApiSelfCheck({
                        chat: _chat,
                        questions: dualQuestions,
                        references,
                        temporaryInstructions,
                        settings,
                    }, { compact: true, allowTransientRetry: false });
                    const retryRawCheck = retryResponse.text;
                    const retryParsed = parseModelOutput(retryRawCheck, dualQuestions);
                    const retryReview = parsePreviousReview(retryRawCheck);
                    if (!initialSelfCheckUsable) {
                        if (!dualParsedHasAnswers(retryParsed)) throw dualNoAnswersError(2);
                        rawCheck = retryRawCheck;
                        dualParsed = retryParsed;
                        previousReview = retryReview || previousReview;
                        dualParsed.repaired = true;
                        dualParsed.recoveryNotes ||= [];
                        dualParsed.recoveryNotes.push('首次没有可识别的自检答案，插件已通过精简上下文重试取得可用答案；若仍有缺项，将逐题标记。');
                        if (dualParsed.status === 'ok') dualParsed.status = 'recovered';
                    } else if (retryReview) {
                        previousReview = retryReview;
                        dualParsed.recoveryNotes ||= [];
                        dualParsed.recoveryNotes.push('插件已从精简重试中恢复上一轮复盘，并保留首次返回的本轮自检答案。');
                    } else {
                        dualParsed.recoveryNotes ||= [];
                        dualParsed.recoveryNotes.push('插件已重试上一轮复盘，但模型仍未返回复盘标签。');
                    }
                } catch (retryError) {
                    if (!initialSelfCheckUsable) {
                        if (retryError?.code === 'empty' && retryError.attempts === 2) throw retryError;
                        const failure = dualNoAnswersError(2);
                        failure.message += ` 精简重试失败：${dualApiFailureMessage(retryError)}`;
                        throw failure;
                    }
                    dualParsed.recoveryNotes ||= [];
                    dualParsed.recoveryNotes.push(`上一轮复盘重试失败：${dualApiFailureMessage(retryError)}`);
                }
            }

            if (!dualParsedHasAnswers(dualParsed)) throw dualNoAnswersError(initialResponse.attempts);
            if (!dualParsedIsComplete(dualParsed, dualQuestions)) dualParsed.status = 'dual_partial';
            if (reviewContentMissing) {
                previousReview = {
                    timestamp: Date.now(), status: 'content_missing', issues: [],
                    reason: '已开启正文过滤，但上一轮没有完整且非空的 <content>…</content>。本轮跳过复盘，没有回退发送全文；本轮自检仍正常执行。',
                };
            } else if (reviewExpected && !previousReview) {
                previousReview = {
                    timestamp: Date.now(),
                    status: 'missing',
                    issues: [],
                    reason: '自检API没有按要求返回 <stsc_previous_review> 复盘标签；本轮已识别的自检答案仍会用于正文，未答项单独标记。',
                };
            }
            pendingRun.dualCheck = rawCheck;
            pendingRun.dualParsed = dualParsed;
            pendingRun.previousReview = previousReview;
            pendingRun.mode = 'dual_api';
            applyDualApiMainPrompt(dualQuestions, dualParsed, rawCheck, settings);
            if (dualParsed.status === 'format_error') {
                toastr.warning('独立自检API已经返回结果，但格式不完整。本轮仍会把结果交给酒馆主API，并在自检记录中标记格式问题。', '墨提斯之镜', { timeOut: 7000 });
            }
        } catch (error) {
            console.error('[STSC] 双API自检调用失败：', error);
            const reason = dualApiFailureMessage(error);
            const character = runtimeCharacterLabel({ characterName: getCurrentEntity()?.name || '' });
            if (settings.dualApi.failureMode === 'fallback_single') {
                addRuntimeLog('warning', '自检API', `${character}：${reason}`, '插件已经自动改用单API继续生成，本轮不会直接中断。', [...getApiErrorHelpIds(error), 34]);
                pendingRun.mode = 'single';
                pendingRun.questions = clone(questions);
                setRuntimePrompt('stsc_main', buildSinglePrompt(questions), settings.injection);
                toastr.warning(`独立自检API调用失败，已自动退回单API模式。原因：${reason}`, '墨提斯之镜', { timeOut: 9000 });
            } else {
                addRuntimeLog('error', '自检API', `${character}：${reason}`, '当前设置要求双API失败时停止，因此本轮生成已经停止。', [...getApiErrorHelpIds(error), 35]);
                abort?.(true);
                pendingRun = null;
                clearRuntimePrompts();
                toastr.error(`独立自检API调用失败，本轮生成已停止。原因：${reason}`, '墨提斯之镜', { timeOut: 9000 });
                return;
            }
        } finally {
            dualApiBusy = false;
        }
    } else {
        setRuntimePrompt('stsc_main', buildSinglePrompt(questions), settings.injection);
    }
};

function activeSummary(settings = getUiSettings()) {
    const entity = getCurrentEntity();
    const general = settings.generalEnabled ? getPresetById(settings.generalPresetId, settings) : null;
    const character = settings.characterEnabled ? getBoundPreset(settings) : null;
    const questions = getActiveQuestions(settings);
    const refs = getActiveReferences(settings);
    const temps = getSelectedTemporaryInstructions({ settings });

    const parts = [];
    if (general?.enabled) parts.push(`通用：${general.name}`);
    if (character?.enabled && character.id !== general?.id) parts.push(`角色：${character.name}`);
    if (!parts.length) parts.push('未启用问题预设');

    return {
        entity,
        questions,
        refs,
        temps,
        presetText: parts.join(' ＋ '),
    };
}

function generationModeLabel(mode, detailed = false) {
    const labels = {
        single: detailed ? '单API调用（一次调用）' : '单API调用',
        dual_api: detailed ? '双API调用（插件API自检＋酒馆主API正文）' : '双API调用',
        // 仅用于兼容旧聊天中已经保存的历史模式名称，不再作为可选或可执行模式。
        strict: detailed ? '旧双阶段模式（已移除）' : '旧双阶段模式',
    };
    return labels[mode] || labels.single;
}

function renderCompact() {
    const settings = getUiSettings();
    if (!settings) return;
    const summary = activeSummary();
    const latest = getLatestResult();

    $('#stsc_enabled').prop('checked', settings.enabled);
    $('#stsc_mode_quick').val(settings.mode);
    $('#stsc_compact_summary').html(
        `<b>${escapeHtml(summary.entity.name)}</b><br>` +
        `${escapeHtml(summary.presetText)}<br>` +
        `本轮共 ${summary.questions.length} 个自检问题，${summary.refs.length} 份参考资料。`
    );

    if (latest) {
        $('#stsc_compact_status').html(
            `<span class="${statusClass(latest.status)}"><b>${statusIcon(latest.status)} ${escapeHtml(statusText(latest.status))}</b></span>` +
            `<br><span class="stsc-muted">${new Date(latest.timestamp).toLocaleString()}</span>`
        );
    } else {
        $('#stsc_compact_status').html('<span class="stsc-muted">还没有自检记录。</span>');
    }
}

function renderManagerSubtitle() {
    const summary = activeSummary();
    $('#stsc_manager_subtitle').text(`${summary.entity.name}｜${summary.presetText}｜${summary.questions.length}题`);
}

function renderAnswerCard(answer, index) {
    const number = index + 1;
    const evidence = answer.evidence || '';
    const evidenceHtml = (answer.requireEvidence || evidence)
        ? `<div class="stsc-evidence-text"><span class="stsc-qa-label">A${number}依据：</span>${escapeHtml(evidence || '（AI未提供该题依据）')}</div>`
        : '';
    const sourceHtml = answer.source
        ? `<div class="stsc-answer-source">问题来源：${escapeHtml(answer.source)}</div>`
        : '';
    return `
        <div class="stsc-answer-card">
            <div class="stsc-question-text"><span class="stsc-qa-label">Q${number}：</span>${escapeHtml(answer.question || '')}</div>
            <div class="stsc-answer-text"><span class="stsc-qa-label">A${number}：</span>${escapeHtml(answer.answer || '（该题AI未作出回答）')}</div>
            ${evidenceHtml}
            ${sourceHtml}
        </div>`;
}

function renderStatusTab() {
    const settings = getUiSettings();
    const summary = activeSummary(settings);
    const latest = getLatestResult();
    const questionList = summary.questions.length
        ? summary.questions.map((q, i) => `<div class="stsc-question-card"><div class="stsc-card-title">${i + 1}. ${escapeHtml(q.text)}</div><div class="stsc-muted">${escapeHtml(q.source || '')}｜${q.type === 'boolean' ? '判断题' : '开放问答'}｜${q.length === 'brief' ? '简短' : q.length === 'detailed' ? '详细' : '标准'}${q.requireEvidence ? '｜需要依据' : ''}</div></div>`).join('')
        : '<div class="stsc-empty">当前没有生效的自检问题。</div>';

    let latestHtml = '<div class="stsc-empty">还没有自检记录。</div>';
    if (latest) {
        const answers = (latest.answers || []).length
            ? latest.answers.map((answer, i) => renderAnswerCard(answer, i)).join('')
            : `<div class="stsc-test-result">${escapeHtml(latest.rawCheck || '没有可显示的自检内容。')}</div>`;

        const issues = (latest.formatIssues || []).length
            ? `<div class="stsc-section"><div class="stsc-section-title stsc-status-warning">${latest.status === 'dual_partial' ? '缺项与格式提示' : '格式提示'}</div>${latest.formatIssues.map(x => `<div>• ${escapeHtml(x)}</div>`).join('')}</div>`
            : '';

        latestHtml = `
            <div class="stsc-meta-row">
                <span class="stsc-status-pill ${statusClass(latest.status)}">${statusIcon(latest.status)} ${escapeHtml(statusText(latest.status))}</span>
                <span class="stsc-status-pill">${escapeHtml(generationModeLabel(latest.mode))}</span>
                <span class="stsc-status-pill">${latest.answeredCount}/${latest.expectedCount} 题</span>
                <span class="stsc-status-pill">${new Date(latest.timestamp).toLocaleString()}</span>
            </div>
            ${issues}
            ${answers}
        `;
    }

    const tempPills = summary.temps.length
        ? `<div class="stsc-selected-instructions">${summary.temps.map(instruction => `<span class="stsc-temp-pill">${escapeHtml(instruction.name)}｜${escapeHtml(instructionActivationLabel(instruction.activation))}</span>`).join('')}</div>`
        : '<div class="stsc-muted">当前没有启用快捷指令。</div>';

    $('#stsc_tab_status').html(`
        <div class="stsc-section stsc-overview">
            <div class="stsc-section-title">当前生效内容</div>
            <dl class="stsc-overview-grid">
                <div><dt>${actionIcon('character')}当前角色</dt><dd>${escapeHtml(summary.entity.name)}</dd></div>
                <div><dt>${actionIcon('mode')}生成模式</dt><dd>${escapeHtml(generationModeLabel(settings.mode, true))}</dd></div>
                <div><dt>${actionIcon('preset')}自检预设</dt><dd>${escapeHtml(summary.presetText)}</dd></div>
                <div><dt>${actionIcon('references')}参考资料</dt><dd>${summary.refs.length ? summary.refs.map(x => escapeHtml(x.name)).join('、') : '无'}</dd></div>
            </dl>
            <div class="stsc-overview-instructions">${actionIcon('instruction')}当前启用的快捷指令</div>
            ${tempPills}
        </div>
        <div class="stsc-section">
            <div class="stsc-section-title">最新一轮自检</div>
            ${latestHtml}
        </div>
        <details class="stsc-section stsc-disclosure">
            <summary class="stsc-section-title">本轮实际生效问题（${summary.questions.length}）</summary>
            ${questionList}
        </details>
    `);
}

function presetOptions(kind, selectedId, settings = getUiSettings()) {
    return settings.presets
        .filter(preset => preset.kind === kind)
        .map(preset => `<option value="${escapeHtml(preset.id)}" ${preset.id === selectedId ? 'selected' : ''}>${escapeHtml(preset.name)}</option>`)
        .join('');
}

function getEditingPreset(kind = null, settings = getUiSettings()) {
    const actualKind = kind || settings.ui.presetSection || 'general';
    const id = actualKind === 'character' ? settings.ui.editingCharacterPresetId : settings.ui.editingGeneralPresetId;
    return settings.presets.find(x => x.id === id && x.kind === actualKind) || null;
}

function renderQuestionCards(preset) {
    if (!preset?.questions.length) return '<div class="stsc-empty">这个预设还没有问题。</div>';
    return preset.questions.map((question, index) => {
        const expanded = expandedQuestionIds.has(question.id);
        const preview = String(question.text || '').trim() || '未填写问题内容';
        return `
        <div class="stsc-question-card stsc-collapsible-card ${expanded ? 'is-expanded' : 'is-collapsed'}" data-question-id="${escapeHtml(question.id)}">
            <div class="stsc-question-summary stsc-collapsible-summary">
                <button class="stsc-collapse-button" type="button" data-action="toggle-question-collapse" aria-expanded="${expanded ? 'true' : 'false'}">
                    <span class="stsc-collapse-chevron" aria-hidden="true">${expanded ? '▾' : '▸'}</span>
                    <span class="stsc-question-summary-text"><b>Q${index + 1}</b><span>${escapeHtml(preview)}</span></span>
                </button>
                <label class="checkbox_label stsc-summary-enable">
                    <input type="checkbox" data-question-field="enabled" ${question.enabled ? 'checked' : ''}>
                    <span>${question.enabled ? '已启用' : '未启用'}</span>
                </label>
            </div>
            <div class="stsc-question-body stsc-collapsible-body">
                <div class="stsc-field">
                    <label>问题内容</label>
                    <textarea class="text_pole stsc-textarea" data-question-field="text">${escapeHtml(question.text)}</textarea>
                </div>
                <div class="stsc-grid-3" style="margin-top:9px">
                    <div class="stsc-field">
                        <div class="stsc-help-label-row"><label>问题类型</label> ${uiHelp('问题类型', '<p>开放问答：让AI自由说明。判断题：要求AI回答是或否，并可补充说明。</p>')}</div>
                        <select class="text_pole" data-question-field="type">
                            <option value="open" ${question.type === 'open' ? 'selected' : ''}>开放问答题</option>
                            <option value="boolean" ${question.type === 'boolean' ? 'selected' : ''}>判断题（是/否）</option>
                        </select>
                    </div>
                    <div class="stsc-field">
                        <div class="stsc-help-label-row"><label>回答程度</label> ${uiHelp('回答程度', '<p>简短、标准、详细控制希望AI回答的篇幅。问题越多、回答越详细，用量和等待通常越多；这不是接口的Token硬上限。</p>')}</div>
                        <select class="text_pole" data-question-field="length">
                            <option value="brief" ${question.length === 'brief' ? 'selected' : ''}>简短</option>
                            <option value="standard" ${question.length === 'standard' ? 'selected' : ''}>标准</option>
                            <option value="detailed" ${question.length === 'detailed' ? 'selected' : ''}>详细</option>
                        </select>
                    </div>
                    <div class="stsc-field">
                        <div class="stsc-help-label-row"><label>回答要求</label> ${uiHelp('回答依据', '<p>勾选后要求AI说明判断来自哪些已有剧情或设定。未提供时会标记缺失；不会替AI编造依据。</p>')}</div>
                        <label class="checkbox_label"><input type="checkbox" data-question-field="requireEvidence" ${question.requireEvidence ? 'checked' : ''}> 要求剧情/设定依据</label>
                    </div>
                </div>
                <div class="stsc-card-actions stsc-collapsible-actions">
                    <button class="menu_button stsc-small-button stsc-icon-action" type="button" data-action="move-question-up" title="上移" aria-label="上移" ${index === 0 ? 'disabled' : ''}>${actionIcon('up')}<span class="stsc-action-label">上移</span></button>
                    <button class="menu_button stsc-small-button stsc-icon-action" type="button" data-action="move-question-down" title="下移" aria-label="下移" ${index === preset.questions.length - 1 ? 'disabled' : ''}>${actionIcon('down')}<span class="stsc-action-label">下移</span></button>
                    <button class="menu_button stsc-small-button stsc-danger-button stsc-icon-action" type="button" data-action="delete-question" title="删除问题" aria-label="删除问题">${actionIcon('trash')}<span class="stsc-action-label">删除</span></button>
                </div>
            </div>
        </div>`;
    }).join('');
}

function closePresetSearch(destroy = false) {
    if (typeof $.fn?.select2 !== 'function') return;
    $('#stsc_tab_presets .stsc-preset-select').each(function () {
        const $select = $(this);
        if (!$select.data('select2')) return;
        if (destroy) {
            $select.data('stscPresetSearchCleanup')?.();
            $select.removeData('stscPresetSearchCleanup').off('.stscPresetSearch');
        }
        $select.select2(destroy ? 'destroy' : 'close');
    });
}

function initializePresetSearch(selectId) {
    // Reuse SillyTavern's bundled widget; keep the native select on older hosts.
    if (typeof $.fn?.select2 !== 'function') return;
    const $select = $('#' + selectId);
    if (!$select.length) return;
    $select.select2({
        width: '100%',
        dropdownParent: $('#stsc_manager_overlay'),
        minimumResultsForSearch: 0,
        selectionCssClass: 'stsc-preset-search-selection',
        dropdownCssClass: 'stsc-preset-search-dropdown',
        language: { noResults: () => '没有匹配的预设' },
    });
    const $parents = $select.parents();
    const scrollEvent = 'scroll.stscPresetSearch.' + selectId;
    const cleanup = () => $parents.off(scrollEvent);
    $select.data('stscPresetSearchCleanup', cleanup);
    $select.on('select2:close.stscPresetSearch', cleanup);
    $select.on('select2:open.stscPresetSearch', () => {
        // Select2 normally locks scrollable ancestors to their opening position.
        // Release only this instance's lock; scrolling the manager dismisses the list.
        const instance = $select.data('select2');
        $parents.off('scroll.select2.' + instance.id);
        cleanup();
        $parents.on(scrollEvent, () => {
            const positions = $parents.toArray().map(node => [node, node.scrollTop, node.scrollLeft]);
            $select.select2('close');
            // Select2 returns focus to its selection on close. Preserve the user's scroll.
            for (const [node, top, left] of positions) {
                node.scrollTop = top;
                node.scrollLeft = left;
            }
        });
        const $search = $('#stsc_manager_overlay .stsc-preset-search-dropdown .select2-search__field');
        $search.attr({ placeholder: '输入预设名称搜索…', 'aria-label': '搜索预设名称' });
        $search[0]?.focus({ preventScroll: true });
    });
}

function renderPresetsTab() {
    closePresetSearch(true);
    const settings = getUiSettings();
    const kind = settings.ui.presetSection === 'character' ? 'character' : 'general';
    const presets = settings.presets.filter(x => x.kind === kind);
    let preset = getEditingPreset(kind);
    if (!preset && presets.length) {
        preset = presets[0];
        if (kind === 'character') settings.ui.editingCharacterPresetId = preset.id;
        else settings.ui.editingGeneralPresetId = preset.id;
    }

    const currentCharacter = getCurrentCharacterEntity();
    const binding = getPresetBindingState(preset);
    const activeGeneral = getPresetById(settings.generalPresetId, settings);
    const pageTitle = kind === 'general' ? '通用预设' : '角色预设';
    const selectId = kind === 'general' ? 'stsc_general_preset_select' : 'stsc_character_preset_select';
    const questionsHtml = renderQuestionCards(preset);

    let presetDetails = '<div class="stsc-empty">还没有预设。请点击“新建预设”。</div>';
    if (preset) {
        const generalBox = kind === 'general' ? `
            <div class="stsc-binding-box">
                当前正在生效的通用预设：<b>${escapeHtml(activeGeneral?.name || '无')}</b>
            </div>
            <div class="stsc-toolbar">
                <button class="menu_button" type="button" data-action="set-general-preset" ${settings.generalPresetId === preset.id ? 'disabled' : ''}>${settings.generalPresetId === preset.id ? '当前通用预设' : '设为当前通用预设'}</button>
                <button class="menu_button" type="button" data-action="test-preset">测试当前实际生效问题（调用一次API）</button>
            </div>` : `
            <div class="stsc-binding-box ${binding.status === 'missing' ? 'stsc-binding-missing' : ''}">
                当前绑定角色卡：<b>${binding.status === 'unbound' ? '未绑定' : escapeHtml(binding.name)}</b>
                ${binding.status === 'missing' ? '<div class="stsc-status-error">⚠ 角色卡丢失：原角色卡可能已被删除或更换。</div>' : ''}
                <div class="stsc-muted" style="margin-top:5px">当前聊天页面：${currentCharacter.key ? escapeHtml(currentCharacter.name) : '未找到角色卡'}</div>
            </div>
            <div class="stsc-toolbar">
                <button class="menu_button" type="button" data-action="bind-current-character">绑定到当前角色</button>
                <button class="menu_button" type="button" data-action="unbind-preset" ${binding.status === 'unbound' ? 'disabled' : ''}>解除绑定</button>
                <button class="menu_button" type="button" data-action="test-preset">测试当前实际生效问题（调用一次API）</button>
            </div>`;

        presetDetails = `
            <div class="stsc-grid-2" style="margin-top:10px">
                <div class="stsc-field"><label>预设名称</label><input id="stsc_preset_name" class="text_pole" type="text" value="${escapeHtml(preset.name)}"></div>
                <div class="stsc-field"><label>预设状态</label><label class="checkbox_label"><input id="stsc_preset_enabled" type="checkbox" ${preset.enabled ? 'checked' : ''}> 启用该预设</label></div>
            </div>
            ${generalBox}`;
    }

    $('#stsc_tab_presets').html(`
        <div class="stsc-section stsc-preset-master-switches">
            <div class="stsc-section-title">自检启用状态</div>
            <div class="stsc-status-switch-grid">
                <label class="checkbox_label"><span class="stsc-signal ${settings.generalEnabled ? 'is-on' : 'is-off'}"></span><input id="stsc_general_enabled" type="checkbox" ${settings.generalEnabled ? 'checked' : ''}> 通用自检${settings.generalEnabled ? '已启用' : '未启用'}</label>
                <div class="stsc-help-label-row"><label class="checkbox_label"><span class="stsc-signal ${settings.characterEnabled ? 'is-on' : 'is-off'}"></span><input id="stsc_character_enabled" type="checkbox" ${settings.characterEnabled ? 'checked' : ''}> 角色自检${settings.characterEnabled ? '已启用' : '未启用'}</label> ${uiHelp("角色自检", `<p>通用与角色自检只在这里启用；插件总开关位于“插件设置”。</p>`)}</div>
            </div>

        </div>
        <div class="stsc-preset-subtabs" role="tablist" aria-label="预设类型">
            <button type="button" class="stsc-preset-subtab ${kind === 'general' ? 'active' : ''}" data-preset-section="general">通用预设</button>
            <button type="button" class="stsc-preset-subtab ${kind === 'character' ? 'active' : ''}" data-preset-section="character">角色预设</button>
        </div>

        <div class="stsc-section">
            <div class="stsc-section-title">${pageTitle} ${uiHelp("使用说明", `<p>${kind === 'general' ? '通用预设可在所有角色中持续生效；可以创建多套，但同一时间只选择一套作为当前通用预设。' : '角色预设创建后默认不绑定。打开角色卡聊天页面后，再手动绑定到当前角色。'}</p><p>导出文件只包含预设名称、类型和问题设置，不包含角色绑定、聊天记录或自检结果。导入内容会先作为未保存更改加入插件。</p>`)}</div>

            <div class="stsc-preset-controls" style="margin-top:10px">
                ${presets.length ? `<select id="${selectId}" class="text_pole stsc-preset-select" aria-label="${pageTitle}，可输入名称搜索">${presetOptions(kind, preset?.id, settings)}</select>` : '<div></div>'}
                <div class="stsc-preset-action-toolbar" role="toolbar" aria-label="预设操作">
                    <button class="menu_button stsc-compact-action" type="button" data-action="open-create-preset" data-kind="${kind}" title="新建预设" aria-label="新建预设">${actionIcon('plus')}<span class="stsc-action-label">新建预设</span></button>
                    <button class="menu_button stsc-compact-action" type="button" data-action="copy-preset" title="复制预设" aria-label="复制预设" ${preset ? '' : 'disabled'}>${actionIcon('copy')}<span class="stsc-action-label">复制</span></button>
                    <button class="menu_button stsc-compact-action" type="button" data-action="export-preset" title="导出当前预设" aria-label="导出当前预设" ${preset ? '' : 'disabled'}>${actionIcon('export')}<span class="stsc-action-label">导出</span></button>
                    <button class="menu_button stsc-compact-action" type="button" data-action="import-preset" title="导入预设" aria-label="导入预设">${actionIcon('import')}<span class="stsc-action-label">导入</span></button>
                    <button class="menu_button stsc-danger-button stsc-compact-action" type="button" data-action="delete-preset" title="删除预设" aria-label="删除预设" ${preset ? '' : 'disabled'}>${actionIcon('trash')}<span class="stsc-action-label">删除</span></button>
                </div>
                <input id="stsc_preset_import_file" class="stsc-file-input" type="file" accept=".json,.stsc-preset.json,application/json" aria-label="选择要导入的自检预设文件">
            </div>

            ${presetDetails}
        </div>

        ${preset ? `
        <div class="stsc-section">
            <div class="stsc-section-title">问题列表</div>
            <div class="stsc-toolbar">
                <button class="menu_button" type="button" data-action="add-question">＋ 添加问题</button>
                <button class="menu_button" type="button" data-action="open-batch-import">批量导入问题</button>
            </div>
            <div id="stsc_question_list">${questionsHtml}</div>
        </div>` : ''}

        ${lastTestResult ? `
        <div class="stsc-section">
            <div class="stsc-section-title">最近一次测试结果</div>
            <div class="stsc-test-result">${escapeHtml(lastTestResult)}</div>
        </div>` : ''}
    `);
    initializePresetSearch(selectId);
}

function renderReferencePlansDialog(id = '') {
    const settings = getUiSettings();
    const plan = getReferencePlan(id, settings) || getEffectiveReferencePlan(settings) || settings.referencePlans[0];
    const previous = referencePlanDialogState;
    const scroll = previous?.mode === 'edit' && previous.id === plan?.id ? $('#stsc_dialog_body').scrollTop() : 0;
    const character = getCurrentCharacterEntity();
    const currentBinding = settings.referencePlanBindings.find(item => item.characterKey === character.key);
    const effective = getEffectiveReferencePlan(settings);
    const options = settings.referencePlans.map(item => `<option value="${escapeHtml(item.id)}" ${item.id === plan?.id ? 'selected' : ''}>${escapeHtml(item.name)}</option>`).join('');
    const boundNames = plan ? settings.referencePlanBindings.filter(item => item.planId === plan.id)
        .map(item => findCharacterEntity(item.characterKey)?.name || item.characterName || '原绑定角色') : [];
    const entries = plan?.entries.map((entry, index) => {
        const reference = settings.references.find(item => item.id === entry.referenceId);
        if (!reference) return '';
        return `<div class="stsc-plan-entry" data-plan-reference-id="${escapeHtml(reference.id)}">
            <b>${escapeHtml(reference.name)}</b>
            <div class="stsc-plan-entry-controls">
                <label class="checkbox_label"><input type="checkbox" data-plan-field="enabled" ${entry.enabled ? 'checked' : ''}>启用资料</label>
                <label class="checkbox_label"><input type="checkbox" data-plan-field="addToCheck" ${entry.addToCheck ? 'checked' : ''} ${entry.enabled ? '' : 'disabled'}>启用自检问答</label>
                <button class="menu_button stsc-small-button" type="button" data-plan-action="up" aria-label="上移资料" ${index ? '' : 'disabled'}>↑</button>
                <button class="menu_button stsc-small-button" type="button" data-plan-action="down" aria-label="下移资料" ${index === plan.entries.length - 1 ? 'disabled' : ''}>↓</button>
                <button class="menu_button stsc-small-button" type="button" data-plan-action="remove" aria-label="移出方案" title="仅移出方案，不删除原资料">− 移出</button>
                <button class="menu_button stsc-small-button" type="button" data-plan-action="edit-source">前往编辑</button>
            </div>
        </div>`;
    }).join('') || '<div class="stsc-empty">方案内还没有资料，可用下方加号添加。空方案生效时不发送任何参考资料。</div>';
    openDialog('资料方案', `<div class="stsc-reference-plans" data-editing-plan-id="${escapeHtml(plan?.id || '')}">
        <div class="stsc-muted">当前角色：${escapeHtml(character.name)}｜当前实际使用：${escapeHtml(effective?.name || '总资料库原有配置')}（按草稿预览）</div>
        <div class="stsc-field"><div class="stsc-help-label-row"><label for="stsc_reference_plan_select">正在编辑的资料方案</label> ${uiHelp('资料方案怎么用', '<p>角色绑定优先于默认方案；没有方案时沿用总库原有配置。选择方案只切换编辑，不自动应用。</p><p>方案内开关、排序及自检问答独立于总库的启停和角色范围；内容仍共用原资料，请到总库编辑。</p><p>共享同一方案的角色会共用其勾选配置；需要不同配置请另建方案。移出资料不会删除总库原资料。</p>')}</div>
            <select id="stsc_reference_plan_select" class="text_pole" ${plan ? '' : 'disabled'}>${options || '<option>暂无方案</option>'}</select></div>
        <div class="stsc-toolbar"><button class="menu_button" type="button" data-plan-action="new">＋ 创建资料方案</button></div>
        ${plan ? `<div class="stsc-field"><label for="stsc_reference_plan_name">方案名称</label>
            <input id="stsc_reference_plan_name" class="text_pole" maxlength="80" value="${escapeHtml(plan.name)}"></div>
            <div class="stsc-toolbar">
                <button class="menu_button" type="button" data-plan-action="rename">重命名</button>
                <button class="menu_button" type="button" data-plan-action="bind" ${character.key ? '' : 'disabled'}>绑定到当前角色</button>
                <button class="menu_button" type="button" data-plan-action="unbind" ${currentBinding?.planId === plan.id ? '' : 'disabled'}>解除当前角色绑定</button>
                <button class="menu_button" type="button" data-plan-action="default" ${settings.defaultReferencePlanId === plan.id ? 'disabled' : ''}>设为默认方案</button>
                <button class="menu_button stsc-danger-button" type="button" data-plan-action="delete">删除方案</button>
            </div>
            <div class="stsc-muted">本方案已绑定：${escapeHtml(boundNames.join('、') || '无')}。${settings.defaultReferencePlanId === plan.id ? '本方案也是默认方案。' : ''}</div>
            <div class="stsc-plan-entries">${entries}</div>
            <button class="menu_button" type="button" data-plan-action="add">＋ 添加资料</button>` : '<div class="stsc-empty">创建方案后，可以组合资料并绑定角色。</div>'}
        <div class="stsc-toolbar"><button class="menu_button" type="button" data-plan-action="clear-default" ${settings.defaultReferencePlanId ? '' : 'disabled'}>取消默认方案，恢复总库配置</button></div>
        <div class="stsc-muted">修改与绑定需要保存；关闭弹窗不会自动保存。</div>
    </div>`, '<button class="menu_button" type="button" data-dialog-action="cancel">返回资料库</button><button class="menu_button stsc-primary-button" type="button" data-plan-action="save">保存全部更改</button>');
    referencePlanDialogState = { mode: 'edit', id: plan?.id || '' };
    $('#stsc_dialog_body').scrollTop(scroll || 0);
}

function openReferencePlanPicker(id = '') {
    const settings = getUiSettings();
    const plan = getReferencePlan(id, settings);
    const used = new Set(plan?.entries.map(entry => entry.referenceId));
    const choices = settings.references.filter(reference => !used.has(reference.id)).map(reference => `
        <label class="stsc-batch-reference-item"><input type="checkbox" data-plan-pick-id="${escapeHtml(reference.id)}">
            <span class="stsc-batch-reference-main"><b>${escapeHtml(reference.name)}</b><span>${escapeHtml(referenceTypeLabel(reference.type))}</span></span></label>`).join('');
    openDialog(plan ? '添加资料到方案' : '创建资料方案', `
        ${plan ? '' : '<div class="stsc-field"><label for="stsc_new_reference_plan_name">方案名称</label><input id="stsc_new_reference_plan_name" class="text_pole" maxlength="80" placeholder="请输入资料方案名称"></div>'}
        <div class="stsc-muted">从总资料库勾选要加入的资料。只保存引用，不复制或删除原资料；添加后默认启用，可在方案里分别关闭。</div>
        <div class="stsc-toolbar"><button class="menu_button" type="button" data-plan-action="pick-all">全选</button><button class="menu_button" type="button" data-plan-action="pick-none">清空选择</button></div>
        <div class="stsc-batch-reference-list">${choices || '<div class="stsc-empty">没有可添加的资料，请先在总资料库新建或导入。</div>'}</div>`,
        '<button class="menu_button" type="button" data-plan-action="back">返回方案</button><button class="menu_button stsc-primary-button" type="button" data-plan-action="confirm-pick">确认选择</button>');
    referencePlanDialogState = { mode: 'pick', id: plan?.id || '' };
}

function handleReferencePlanAction(action, referenceId = '') {
    const settings = getUiSettings();
    const plan = getReferencePlan(referencePlanDialogState?.id, settings);
    if (action === 'new') return openReferencePlanPicker();
    if (action === 'back') return renderReferencePlansDialog(plan?.id);
    if (action === 'pick-all' || action === 'pick-none') {
        $('#stsc_dialog_body [data-plan-pick-id]').prop('checked', action === 'pick-all');
        return;
    }
    if (action === 'save') {
        closeDialog();
        commitEditDraft();
        return;
    }
    if (action === 'confirm-pick') {
        const ids = $('#stsc_dialog_body [data-plan-pick-id]:checked').map((_, element) => String($(element).data('plan-pick-id'))).get();
        const target = plan || createReferencePlan(document.getElementById('stsc_new_reference_plan_name')?.value, ids, settings);
        if (plan) addReferencePlanEntries(plan, ids, settings);
        markDirty();
        renderReferencesTab();
        return renderReferencePlansDialog(target.id);
    }
    if (action === 'clear-default') {
        settings.defaultReferencePlanId = '';
    } else {
        if (!plan) return;
        if (action === 'add') return openReferencePlanPicker(plan.id);
        if (action === 'rename') plan.name = referencePlanName(document.getElementById('stsc_reference_plan_name')?.value, plan.id, settings);
        else if (action === 'bind') bindReferencePlan(plan.id, settings);
        else if (action === 'unbind') {
            const key = getCurrentCharacterEntity().key;
            settings.referencePlanBindings = settings.referencePlanBindings.filter(item => item.characterKey !== key || item.planId !== plan.id);
        } else if (action === 'default') settings.defaultReferencePlanId = plan.id;
        else if (action === 'delete') {
            openDeleteConfirmation({ title: '删除资料方案', message: `确定删除方案“${plan.name}”吗？`,
                detail: '只删除方案及它的角色/默认绑定，不会删除总资料库的任何资料。绑定角色将改用默认方案或总库原有配置。',
                perform: () => { deleteReferencePlan(plan.id, settings); markDirty(); renderReferencesTab(); renderReferencePlansDialog(); } });
            return;
        } else {
            const index = plan.entries.findIndex(entry => entry.referenceId === referenceId);
            if (index < 0) return;
            if (action === 'edit-source') {
                closeDialog();
                revealReferenceGroup(referenceId, settings);
                expandedReferenceIds.add(referenceId);
                renderReferencesTab();
                // Native scrolling, no lock handlers or changes to other plugin menus.
                document.getElementById('stsc_tab_references')?.querySelectorAll('[data-reference-id]').forEach(card => {
                    if (card.dataset.referenceId === referenceId) card.scrollIntoView({ block: 'start' });
                });
                return;
            }
            if (action === 'remove') plan.entries.splice(index, 1);
            else if (action === 'up' || action === 'down') {
                const next = index + (action === 'up' ? -1 : 1);
                if (next < 0 || next >= plan.entries.length) return;
                [plan.entries[index], plan.entries[next]] = [plan.entries[next], plan.entries[index]];
            } else return;
        }
    }
    markDirty();
    renderReferencesTab();
    renderReferencePlansDialog(plan?.id);
}

function openReferenceGroupDialog(action, id = '') {
    const settings = getUiSettings();
    const group = referenceGroupsForUi(settings).find(group => group.id === id);
    if (action !== 'new' && !group) return;
    if (action === 'delete') {
        if (!id) return;
        openDeleteConfirmation({title: '删除资料分组', message: `确定删除分组“${group.name}”吗？`,
            detail: '组内资料全部移回默认分组，不删除资料，也不改变资料方案或角色绑定。点击保存更改后生效。',
            perform: () => { if (deleteReferenceGroup(id, getUiSettings())) { markDirty(); renderReferencesTab(); } }});
        return;
    }
    if (action === 'move') {
        const choices = settings.references.filter(reference => (reference.groupId || '') !== id).map(reference => `
            <label class="stsc-batch-reference-item"><input type="checkbox" data-group-pick-id="${escapeHtml(reference.id)}">
            <span class="stsc-batch-reference-main"><b>${escapeHtml(reference.name)}</b><span>${escapeHtml(referenceGroupsForUi(settings).find(group => group.id === (reference.groupId || ''))?.name || '默认分组')}</span></span></label>`).join('');
        openDialog(`移入资料：${group.name}`, `<div class="stsc-muted">勾选要移入的资料，只调整所属分组，不复制资料、不改变启用和自检设置。</div>
            <div class="stsc-toolbar"><button class="menu_button" type="button" data-reference-group-action="pick-all">全选</button><button class="menu_button" type="button" data-reference-group-action="pick-none">清空选择</button></div>
            <div class="stsc-batch-reference-list">${choices || '<div class="stsc-empty">没有其他分组的资料可移入。</div>'}</div>`,
            `<button class="menu_button" type="button" data-dialog-action="cancel">取消</button><button class="menu_button stsc-primary-button" type="button" data-reference-group-action="confirm-move" data-group-id="${escapeHtml(id)}">确认移入</button>`);
        return;
    }
    openDialog(action === 'new' ? '新建资料分组' : '重命名资料分组',
        `<div class="stsc-field"><label for="stsc_reference_group_name">分组名称</label><input id="stsc_reference_group_name" class="text_pole" type="text" maxlength="80" value="${escapeHtml(action === 'new' ? '' : group.name)}"></div><div class="stsc-muted">只整理总资料库，不改变资料方案、启用状态和发送顺序。完成后请点击顶部“保存更改”。</div><div id="stsc_reference_group_error" class="stsc-dialog-error"></div>`,
        `<button class="menu_button" type="button" data-dialog-action="cancel">取消</button><button class="menu_button stsc-primary-button" type="button" data-reference-group-action="${action === 'new' ? 'confirm-new' : 'confirm-rename'}" data-group-id="${escapeHtml(id)}">确认</button>`);
}

function handleReferenceGroupAction(action, id = '') {
    const settings = getUiSettings();
    if (['new', 'rename', 'delete', 'move'].includes(action)) return openReferenceGroupDialog(action, id);
    if (action === 'toggle') {
        if (collapsedReferenceGroupIds.has(id)) collapsedReferenceGroupIds.delete(id);
        else collapsedReferenceGroupIds.add(id);
        renderReferencesTab();
        return;
    }
    if (action === 'pick-all' || action === 'pick-none') {
        $('#stsc_dialog_body [data-group-pick-id]').prop('checked', action === 'pick-all');
        return;
    }
    try {
        if (action === 'confirm-new' || action === 'confirm-rename') {
            const group = setReferenceGroupName(document.getElementById('stsc_reference_group_name')?.value, action === 'confirm-new' ? null : id, settings);
            referenceGroupFilter = group.id;
            collapsedReferenceGroupIds.delete(group.id);
        } else if (action === 'confirm-move') {
            const ids = $('#stsc_dialog_body [data-group-pick-id]:checked').map((_, element) => String($(element).data('group-pick-id'))).get();
            if (!ids.length) { toastr.warning('请至少选择一条资料。', '墨提斯之镜'); return; }
            if (!moveReferencesToGroup(ids, id, settings)) return;
            referenceGroupFilter = id;
            collapsedReferenceGroupIds.delete(id);
        } else return;
        markDirty(); closeDialog(); renderReferencesTab();
    } catch (error) {
        $('#stsc_reference_group_error').text(error.message);
        toastr.warning(error.message, '墨提斯之镜');
    }
}

function renderReferencesTab() {
    const settings = getUiSettings();
    const entity = getCurrentEntity();
    const groups = referenceGroupsForUi(settings);
    if (referenceGroupFilter !== null && !groups.some(group => group.id === referenceGroupFilter)) referenceGroupFilter = null;
    const renderCards = items => items.length
        ? items.map((reference, index) => {
            const expanded = expandedReferenceIds.has(reference.id);
            const config = referenceTypeConfig(reference.type);
            const questionDisabled = !reference.enabled;
            const scopeText = reference.scope === 'character'
                ? `角色专属${reference.characterKey ? '（已绑定）' : '（未绑定）'}`
                : '通用生效';

            return `
            <div class="stsc-reference-card ${expanded ? 'is-expanded' : 'is-collapsed'}" data-reference-id="${escapeHtml(reference.id)}">
                <div class="stsc-reference-summary">
                    <button class="stsc-reference-collapse-button" type="button" data-action="toggle-reference-collapse" aria-expanded="${expanded ? 'true' : 'false'}">
                        <span class="stsc-reference-chevron" aria-hidden="true">${expanded ? '▾' : '▸'}</span>
                        <span class="stsc-reference-summary-name">${escapeHtml(reference.name)}</span>
                    </button>
                    <label class="checkbox_label stsc-reference-enable">
                        <input type="checkbox" data-reference-field="enabled" ${reference.enabled ? 'checked' : ''}>
                        <span>${reference.enabled ? '已启用' : '未启用'}</span>
                    </label>
                    <div class="stsc-reference-order-actions">
                        <button class="menu_button stsc-small-button stsc-icon-action" type="button" data-action="move-reference-up" title="上移资料及自检问题" aria-label="上移资料及自检问题" ${index === 0 ? 'disabled' : ''}>${actionIcon('up')}<span class="stsc-action-label">上移</span></button>
                        <button class="menu_button stsc-small-button stsc-icon-action" type="button" data-action="move-reference-down" title="下移资料及自检问题" aria-label="下移资料及自检问题" ${index === items.length - 1 ? 'disabled' : ''}>${actionIcon('down')}<span class="stsc-action-label">下移</span></button>
                    </div>
                </div>

                <label class="stsc-reference-group-picker">所属分组 <select class="text_pole" data-reference-field="groupId" aria-label="移动${escapeHtml(reference.name)}到分组">${referenceGroupOptions(reference.groupId || '', settings)}</select></label>
                <div class="stsc-reference-body">
                    <div class="stsc-grid-2">
                        <div class="stsc-field">
                            <label>资料库名称</label>
                            <input class="text_pole" data-reference-field="name" type="text" maxlength="80" value="${escapeHtml(reference.name)}">
                            <div class="stsc-dialog-error" data-reference-name-error></div>
                        </div>
                        <div class="stsc-field">
                            <div class="stsc-help-label-row"><label>资料类型</label> ${uiHelp("资料类型", `<p>${escapeHtml(referencePositionHint(reference))}</p>`)}</div>
                            <select class="text_pole" data-reference-field="type">
                                <option value="style" ${reference.type === 'style' ? 'selected' : ''}>文风</option>
                                <option value="restriction" ${reference.type === 'restriction' ? 'selected' : ''}>限制</option>
                                <option value="other" ${reference.type === 'other' ? 'selected' : ''}>其他</option>
                            </select>

                        </div>
                    </div>

                    <div class="stsc-field" style="margin-top:9px">
                        <label>${config.label}内容</label>
                        <textarea class="text_pole stsc-textarea" data-reference-field="content" placeholder="在这里填写要注入给 AI 的完整资料内容">${escapeHtml(reference.content)}</textarea>
                    </div>

                    <div class="stsc-grid-2" style="margin-top:9px">
                        <div class="stsc-field">
                            <label>生效范围</label>
                            <select class="text_pole" data-reference-field="scope">
                                <option value="global" ${reference.scope === 'global' ? 'selected' : ''}>通用生效</option>
                                <option value="character" ${reference.scope === 'character' ? 'selected' : ''}>角色专属</option>
                            </select>
                            <div class="stsc-muted">当前：${escapeHtml(scopeText)}</div>
                        </div>
                        <div class="stsc-field">
                            <label>角色绑定</label>
                            <button class="menu_button" type="button" data-action="bind-reference-character">绑定到 ${escapeHtml(entity.name)}</button>
                            ${reference.characterKey ? `<div class="stsc-muted">已保存角色绑定；切换为“通用生效”时不会删除绑定记录。</div>` : '<div class="stsc-muted">角色专属资料需要先进入对应角色聊天并完成绑定。</div>'}
                        </div>
                    </div>

                    <div class="stsc-section stsc-reference-injection-section">
                        <div class="stsc-section-title">注入设置 ${uiHelp("注入设置", `<p>创建时已按“${config.label}”自动选择推荐位置，仍可手动调整。</p>`)}</div>

                        <div class="stsc-grid-3" style="margin-top:9px">
                            <div class="stsc-field">
                                <label>注入位置</label>
                                <select class="text_pole" data-reference-field="position">
                                    <option value="before" ${reference.position === 'before' ? 'selected' : ''}>系统最前</option>
                                    <option value="prompt" ${reference.position === 'prompt' ? 'selected' : ''}>主提示词内</option>
                                    <option value="chat" ${reference.position === 'chat' ? 'selected' : ''}>聊天深度</option>
                                </select>
                            </div>
                            <div class="stsc-field">
                                <label>深度（0～20）</label>
                                <input class="text_pole" data-reference-field="depth" type="number" min="0" max="20" value="${reference.depth}">
                            </div>
                            <div class="stsc-field">
                                <label>角色</label>
                                <select class="text_pole" data-reference-field="role">
                                    <option value="system" ${reference.role === 'system' ? 'selected' : ''}>System</option>
                                    <option value="user" ${reference.role === 'user' ? 'selected' : ''}>User</option>
                                    <option value="assistant" ${reference.role === 'assistant' ? 'selected' : ''}>Assistant</option>
                                </select>
                            </div>
                        </div>
                    </div>

                    <div class="stsc-reference-question-section ${questionDisabled ? 'is-disabled' : ''}">
                        <label class="checkbox_label">
                            <input type="checkbox" data-reference-field="addToCheck" ${reference.addToCheck ? 'checked' : ''} ${questionDisabled ? 'disabled' : ''}>
                            自动加入自检问答末尾
                        </label>
                        <div class="stsc-muted">${questionDisabled ? '请先启用这个资料库，才能启用对应的自检问题。' : '启用后，AI 会先看到资料内容，再回答下面的自检问题。'}</div>
                        <div class="stsc-field" style="margin-top:8px">
                            <div class="stsc-help-label-row"><label>自动生成的自检问题（可修改）</label> ${uiHelp("自动生成的自检问题（可修改）", `<p>可使用 {{name}} 代表资料库名称。该问题固定要求提供依据。</p>`)}</div>
                            <textarea class="text_pole" data-reference-field="autoQuestion">${escapeHtml(reference.autoQuestion)}</textarea>

                        </div>
                    </div>

                    <div class="stsc-button-row stsc-reference-danger-row">
                        <button class="menu_button stsc-compact-action" type="button" data-action="export-reference" title="导出这个资料库" aria-label="导出这个资料库">${actionIcon('export')}<span class="stsc-action-label">导出资料库</span></button>
                        <button class="menu_button stsc-danger-button stsc-compact-action" type="button" data-action="delete-reference" title="删除这个资料库" aria-label="删除这个资料库">${actionIcon('trash')}<span class="stsc-action-label">删除资料库</span></button>
                    </div>
                </div>
            </div>`;
        }).join('')
        : '<div class="stsc-empty">此分组还没有资料，可点击“移入资料”，或新建资料后选择此分组。</div>';
    const references = groups.filter(group => referenceGroupFilter === null || group.id === referenceGroupFilter).map(group => {
        const members = settings.references.filter(reference => (reference.groupId || '') === group.id);
        const collapsed = collapsedReferenceGroupIds.has(group.id);
        return `<section class="stsc-reference-group" data-library-group-id="${escapeHtml(group.id)}">
            <div class="stsc-reference-group-header"><button class="stsc-reference-group-toggle" type="button" data-reference-group-action="toggle" data-group-id="${escapeHtml(group.id)}" aria-expanded="${!collapsed}">${collapsed ? '▸' : '▾'} ${escapeHtml(group.name)} <span>（${members.length}条）</span></button>
                <div class="stsc-reference-group-actions"><button class="menu_button stsc-small-button" type="button" data-reference-group-action="move" data-group-id="${escapeHtml(group.id)}">移入资料</button>
                ${group.id ? `<button class="menu_button stsc-small-button" type="button" data-reference-group-action="rename" data-group-id="${escapeHtml(group.id)}">改名</button><button class="menu_button stsc-small-button stsc-danger-button" type="button" data-reference-group-action="delete" data-group-id="${escapeHtml(group.id)}">删除分组</button>` : ''}</div></div>
            <div class="stsc-reference-group-content" ${collapsed ? 'hidden' : ''}>${renderCards(members)}</div></section>`;
    }).join('');

    $('#stsc_tab_references').html(`
        <div class="stsc-section">
            <div class="stsc-section-title">参考资料库 ${uiHelp("参考资料库", `<p>像世界书一样保存文风、强制限制或其他长期资料。所有资料默认折叠；只有启用资料库后，才能开启它对应的自检问题。</p><p>使用每条资料右侧的上移／下移调整顺序，关联自检问题会同步排序；点击“保存更改”后生效。不改变通用、角色与资料问题的分组顺序。</p><p>绑定资料方案后，资料启停、顺序与自检问答按方案配置生效；下面总库的启停与角色范围仅在未使用方案时生效，内容编辑仍会同步到所有方案。</p><p>支持导入单个资料库或一次导入整个资料库合集。导入内容默认保持关闭，角色绑定不会随文件导入；请展开检查后再手动启用。</p>`)}</div>
            <div class="stsc-toolbar"><button class="menu_button" type="button" data-action="open-reference-plans">资料方案</button>
                <span class="stsc-muted">当前使用：${escapeHtml(getEffectiveReferencePlan(settings)?.name || '总资料库原有配置')}</span></div>



            <div class="stsc-toolbar stsc-reference-action-toolbar" style="margin-top:9px">
                <button class="menu_button" type="button" data-reference-group-action="new">新建分组</button>
                <button class="menu_button stsc-compact-action" type="button" data-action="open-create-reference" title="新建资料库" aria-label="新建资料库">${actionIcon('plus')}<span class="stsc-action-label">新建资料库</span></button>
                <button class="menu_button stsc-compact-action" type="button" data-action="batch-export-references" title="批量导出资料库" aria-label="批量导出资料库" ${settings.references.length ? '' : 'disabled'}>${actionIcon('archive')}<span class="stsc-action-label">批量导出</span></button>
                <button class="menu_button stsc-compact-action" type="button" data-action="import-reference" title="导入资料库或资料库合集" aria-label="导入资料库或资料库合集">${actionIcon('import')}<span class="stsc-action-label">导入资料库</span></button>
                <button class="menu_button" type="button" data-action="import-reference-source">从预设／世界书导入</button>
                <input id="stsc_reference_import_file" class="stsc-file-input" type="file" accept=".json,.stsc-reference.json,.stsc-references.json,application/json" aria-label="选择要导入的参考资料库文件或合集文件">
            </div>

            <div class="stsc-field stsc-reference-group-filter"><div class="stsc-help-label-row"><label for="stsc_reference_group_filter">查看分组</label> ${uiHelp("查看分组", `<p>分组仅用于整理，不决定启用状态或发送顺序。条目上移／下移在组内调整；资料方案仍使用自己的顺序。删除分组只把资料移回默认分组。分组修改需点击顶部“保存更改”。</p>`)}</div><select id="stsc_reference_group_filter" class="text_pole"><option value="*" ${referenceGroupFilter === null ? 'selected' : ''}>全部分组</option>${referenceGroupOptions(referenceGroupFilter, settings)}</select></div>

            <div class="stsc-reference-list">${references}</div>
        </div>
    `);
}
function renderTemporaryTab() {
    const settings = getUiSettings();
    const instructions = settings.temporaryInstructions.length
        ? settings.temporaryInstructions.map((instruction, index) => {
            const expanded = expandedInstructionIds.has(instruction.id);
            const mode = instructionActivationMode(instruction.id, settings);
            const preview = String(instruction.content || '').trim() || '尚未填写指令内容';
            return `
            <div class="stsc-temp-card stsc-collapsible-card ${expanded ? 'is-expanded' : 'is-collapsed'}" data-temp-id="${escapeHtml(instruction.id)}">
                <div class="stsc-temp-summary stsc-collapsible-summary">
                    <button class="stsc-collapse-button" type="button" data-action="toggle-temp-collapse" aria-expanded="${expanded ? 'true' : 'false'}">
                        <span class="stsc-collapse-chevron" aria-hidden="true">${expanded ? '▾' : '▸'}</span>
                        <span class="stsc-temp-summary-text"><b id="stsc_instruction_name_${index}">${escapeHtml(instruction.name)}</b><span>${escapeHtml(preview)}</span></span>
                    </button>
                    <button type="button" class="stsc-instruction-switch" role="switch" data-manager-instruction-switch
                        aria-labelledby="stsc_instruction_name_${index}" aria-checked="${mode !== 'off'}" data-activation="${mode}"
                        title="${instructionActivationLabel(mode)}（保存后生效）"></button>
                </div>
                <div class="stsc-temp-body stsc-collapsible-body">
                    <label class="stsc-instruction-setting">启用方式
                        <select class="text_pole stsc-manager-instruction-mode stsc-instruction-mode-${mode}" data-manager-instruction-mode aria-label="${escapeHtml(instruction.name)}的启用方式（保存后生效）" title="保存更改后生效">
                            <option value="off" ${mode === 'off' ? 'selected' : ''}>关闭</option>
                            <option value="once" ${mode === 'once' ? 'selected' : ''}>临时一轮</option>
                            <option value="always" ${mode === 'always' ? 'selected' : ''}>常开</option>
                        </select>
                    </label>
                    <div class="stsc-field"><label>指令名称</label><input class="text_pole" data-temp-field="name" type="text" value="${escapeHtml(instruction.name)}"></div>
                    <div class="stsc-field" style="margin-top:8px"><div class="stsc-help-label-row"><label>发送给 AI 的指令内容</label> ${uiHelp("发送给 AI 的指令内容", `<p>右侧滑块可关闭或常开，展开后可选“临时一轮”。点击顶部“保存更改”后生效。临时一轮在下一次生成开始后自动关闭；常开持续用于之后的生成，不改变已经开始的本轮请求。</p>`)}</div><textarea class="text_pole stsc-textarea" data-temp-field="content">${escapeHtml(instruction.content)}</textarea></div>

                    <div class="stsc-card-actions stsc-collapsible-actions">
                        <button class="menu_button stsc-small-button stsc-danger-button stsc-icon-action" type="button" data-action="delete-temp" title="删除指令" aria-label="删除指令">${actionIcon('trash')}<span class="stsc-action-label">删除指令</span></button>
                    </div>
                </div>
            </div>`;
        }).join('')
        : '<div class="stsc-empty">还没有保存快捷指令。</div>';

    $('#stsc_tab_temporary').html(`
        <div class="stsc-section">
            <div class="stsc-section-title">快捷指令库 ${uiHelp("快捷指令库", `<p>点右侧滑块：左关、右常开，无需打开悬浮窗。点指令名称展开，可选“临时一轮”（金色滑块标有 1），下一次生成开始后自动关闭。修改后点击顶部“保存更改”。悬浮窗中的切换仍会立即保存。</p>`)}</div>

            <div class="stsc-toolbar" style="margin-top:9px">
                <button class="menu_button" data-action="add-temp">＋ 新建快捷指令</button>
            </div>
            <div class="stsc-instruction-list">${instructions}</div>
        </div>
    `);
}

// Explanations remain next to their controls without occupying the working area.
// Only escaped, renderer-owned markup goes in these inert templates (never settings or keys).
function uiHelp(title, bodyHtml) {
    return `<span class="stsc-inline-help"><button class="stsc-help-button" type="button" data-ui-help aria-haspopup="dialog" aria-label="${escapeHtml(title)}：查看说明" title="查看说明">?</button><template data-ui-help-content><h3>${escapeHtml(title)}</h3>${bodyHtml}</template></span>`;
}

function openUiHelp(button) {
    const template = button.nextElementSibling;
    const dialog = document.getElementById('stsc_help_dialog');
    if (!template?.content || !dialog || dialog.open) return;
    const body = document.getElementById('stsc_help_body');
    body.replaceChildren(template.content.cloneNode(true));
    applyTheme();
    dialog.showModal();
}

function renderSettingsTab() {
    const settings = getUiSettings();
    const dual = settings.dualApi || DEFAULT_SETTINGS.dualApi;
    const activeProfile = settings.apiProfiles.find(profile => profile.id === settings.activeApiProfileId);
    const dualVisible = settings.mode === 'dual_api';
    const customTurnsVisible = dual.contextMode === 'custom';
    const modelOptions = dualApiModelOptionsHtml(dual);
    const apiTest = dualApiConnectionTestResult?.signature === apiTestSignature(dual) ? dualApiConnectionTestResult : null;
    $('#stsc_tab_settings').html(`



        <div class="stsc-section">
            <div class="stsc-section-title">运行方式</div>
            <label class="checkbox_label"><input id="stsc_setting_enabled" type="checkbox" ${settings.enabled ? 'checked' : ''}> 启用插件</label>
            <div style="margin-top:10px">
                <div class="stsc-field"><div class="stsc-help-label-row"><label>生成模式</label> ${uiHelp('单API与双API怎么选', `<div class="stsc-dual-branch-grid">
                    <div class="stsc-dual-branch ${settings.mode === 'single' ? 'is-active' : ''}">
                        <b>单API调用（默认）</b>
                        <span><b>优点：</b>速度快、省额度，同一模型连续完成自检和正文，角色与文风通常更自然。</span>
                        <span><b>不足：</b>问题较多时可能漏答或分心，复杂格式与硬性限制的执行稳定性稍弱。</span>
                    </div>
                    <div class="stsc-dual-branch ${settings.mode === 'dual_api' ? 'is-active' : ''}">
                        <b>双API调用</b>
                        <span><b>优点：</b>自检与正文分工，复杂规则、关系阶段和固定格式通常更稳定，也更方便查看与排查。</span>
                        <span><b>不足：</b>会增加一次调用与等待；自检模型判断错误时，也可能把错误规则传给正文模型。</span>
                    </div>
                </div><p>单API一次生成；双API会增加一次自检调用与等待。按需要选择，不必同时使用。</p>`)}</div><select id="stsc_setting_mode" class="text_pole">
                    <option value="single" ${settings.mode === 'single' ? 'selected' : ''}>单API · 一次生成</option>
                    <option value="dual_api" ${settings.mode === 'dual_api' ? 'selected' : ''}>双API · 独立自检</option>
                </select>
                <div class="stsc-mode-help">${settings.mode === 'single' ? '自检与正文一次生成' : '先由副API自检，再由主API写正文'}</div></div>
            </div>

        </div>

        <details class="stsc-section stsc-disclosure stsc-runtime-details">
            <summary class="stsc-section-title">运行状态</summary>
            <div class="stsc-status-lights">
                <span><i class="stsc-signal ${settings.enabled ? 'is-on' : 'is-off'}"></i>插件${settings.enabled ? '已启用' : '未启用'}</span>
                <span><i class="stsc-signal ${settings.generalEnabled ? 'is-on' : 'is-off'}"></i>通用自检${settings.generalEnabled ? '已启用' : '未启用'}</span>
                <span><i class="stsc-signal ${settings.characterEnabled ? 'is-on' : 'is-off'}"></i>角色自检${settings.characterEnabled ? '已启用' : '未启用'}</span>
                <span><i class="stsc-signal ${settings.mode === 'dual_api' ? 'is-on' : 'is-na'}"></i>${settings.mode === 'dual_api' ? '双API模式' : '单API模式'}</span>
                <span id="stsc_api_test_status"><i class="stsc-signal ${apiTest ? (apiTest.ok ? 'is-on' : 'is-off') : 'is-na'}"></i>${apiTest ? (apiTest.ok ? '自检API已通过连接测试' : '自检API连接测试失败') : '自检API尚未测试'}</span>
                <span><i class="stsc-signal ${settings.mode === 'dual_api' ? (dual.transformFormat ? 'is-on' : 'is-off') : 'is-na'}"></i>强力规范转化</span>
                <span><i class="stsc-signal ${settings.mode === 'dual_api' ? (dual.previousReview ? 'is-on' : 'is-off') : 'is-na'}"></i>上一轮复盘</span>
            </div>
        </details>
        <div id="stsc_dual_api_section" class="stsc-section stsc-dual-api-section ${dualVisible ? '' : 'stsc-hidden'}">
            <div class="stsc-section-title stsc-section-title-row">
                <span>双API调用设置 ${uiHelp('双API调用流程', `<div class="stsc-dev-notice">
                双API核心流程已启用：每次生成会先消耗一次自检API调用，再把自检结果临时交给酒馆主API生成正文。可选择开启上一轮复盘和强力规范。
            </div>`)}</span>
                <span class="stsc-dev-pill">独立自检</span>
            </div>


            <div class="stsc-dual-branch-card stsc-api-profiles" style="margin-top:12px">
                <div class="stsc-section-title">保存的API配置</div>
                <div class="stsc-grid-2">
                    <div class="stsc-field">
                        <label for="stsc_api_profile_select">切换配置</label>
                        <select id="stsc_api_profile_select" class="text_pole">
                            <option value="" ${!activeProfile ? 'selected' : ''}>当前配置（未命名）</option>
                            ${settings.apiProfiles.map(profile => `<option value="${escapeHtml(profile.id)}" ${profile.id === settings.activeApiProfileId ? 'selected' : ''}>${escapeHtml(profile.name)}</option>`).join('')}
                        </select>
                    </div>
                    <div class="stsc-field">
                        <div class="stsc-help-label-row"><label for="stsc_api_profile_name">配置名称</label> ${uiHelp("配置名称", `<p>每套配置保存接口、Key、模型和请求参数。修改或切换时记住当前配置；点击顶部“保存更改”后长期保留，放弃更改则恢复原配置。密钥仅保存在酒馆设置中。</p>`)}</div>
                        <input id="stsc_api_profile_name" class="text_pole" type="text" maxlength="80" autocomplete="off" placeholder="例如：日常自检、备用接口" value="${escapeHtml(activeProfile?.name || '')}">
                    </div>
                </div>
                <div class="stsc-toolbar" style="margin-top:8px">
                    <button class="menu_button" type="button" data-action="create-api-profile">保存为新配置</button>
                    <button class="menu_button" type="button" data-action="rename-api-profile" ${!activeProfile ? 'disabled' : ''}>重命名</button>
                    <button class="menu_button stsc-danger-button" type="button" data-action="delete-api-profile" ${!activeProfile ? 'disabled' : ''}>删除配置</button>
                </div>

            </div>

            <div class="stsc-field" style="margin-top:12px">
                <div class="stsc-help-label-row"><label for="stsc_dual_provider">自检 API 供应商</label> ${uiHelp("自检 API 供应商", `<p>${escapeHtml(getProvider(dual).hint)}</p><p>切换供应商会清空当前密钥、模型和可选请求参数，保留附加提示词，保存后生效。不会自动发送连接请求。</p>`)}</div>
                <select id="stsc_dual_provider" class="text_pole">
                    ${Object.entries(API_PROVIDERS).map(([id, provider]) => `<option value="${id}" ${providerId(dual.provider) === id ? 'selected' : ''}>${escapeHtml(provider.name)}</option>`).join('')}
                </select>


            </div>
            <div class="stsc-grid-2" style="margin-top:12px">
                <div class="stsc-field">
                    <div class="stsc-help-label-row"><label>自检API接口地址</label> ${uiHelp("自检API接口地址", `<p>保留供应商给出的完整基础路径，不要统一改成 /v1。不要在地址里包含密钥。</p>`)}</div>
                    <input id="stsc_dual_endpoint" class="text_pole" type="text" autocomplete="off" placeholder="例如：https://example.com/v1" value="${escapeHtml(dual.endpoint)}">

                </div>
                <div class="stsc-field">
                    <div class="stsc-help-label-row"><label>自检模型</label> ${uiHelp("自检模型", `<p>支持手动填写；刷新列表不会覆盖已填模型。Plan 的模型请按套餐控制台填写。</p>`)}</div>
                    <input id="stsc_dual_model_manual" class="text_pole" type="text" autocomplete="off" placeholder="填写控制台中的模型 ID" value="${escapeHtml(dual.model)}">
                    <div class="stsc-model-row">
                        <select id="stsc_dual_model" class="text_pole" ${dualApiModels.length && !dualApiModelsLoading ? '' : 'disabled'}>
                            ${modelOptions}
                        </select>
                        <button id="stsc_refresh_models" class="menu_button stsc-small-button" type="button" ${normalizeDualApiBaseUrl(dual.endpoint) && getProvider(dual).models && !dualApiModelsLoading ? '' : 'disabled'}>${dualApiModelsLoading ? '获取中…' : '刷新模型'}</button>
                    </div>
                    <div id="stsc_dual_model_status" class="stsc-muted stsc-model-status ${dualApiModelsError ? 'stsc-model-status-error' : ''} ${dualApiModels.length && !dualApiModelsError ? 'stsc-model-status-success' : ''}">${escapeHtml(dualApiModelStatusText(dual))}</div>

                </div>
            </div>

            <div class="stsc-field" style="margin-top:10px">
                <div class="stsc-help-label-row"><label>API密钥</label> ${uiHelp("API密钥", `<p>密钥保存在当前酒馆的插件设置中，不会写入导出的预设或资料库文件。</p><p>仅发送一句测试文字，不发送附加提示词、角色卡和聊天记录；会产生少量 API 用量。测试使用当前表单参数，不自动保存。</p>`)}</div>
                <div class="stsc-secret-row">
                    <input id="stsc_dual_api_key" class="text_pole" type="password" autocomplete="new-password" placeholder="sk-…" value="${escapeHtml(dual.apiKey)}">
                    <button id="stsc_toggle_api_key" class="menu_button stsc-small-button" type="button">显示</button>
                </div>

                <button id="stsc_test_api_connection" class="menu_button" type="button" ${dualApiConnectionTestBusy ? 'disabled' : ''}>${dualApiConnectionTestBusy ? '测试中…' : '测试连接（少量用量）'}</button>

            </div>

            <details class="stsc-dual-branch-card stsc-advanced-settings">
                <summary class="stsc-section-title">模型请求参数（可选）</summary>
                <div class="stsc-grid-3">
                    <div class="stsc-field">
                        <label for="stsc_dual_temperature">温度 Temperature</label>
                        <input id="stsc_dual_temperature" class="text_pole" type="number" min="0" max="${dual.provider === 'claude' ? 1 : 2}" step="any" placeholder="供应商默认" value="${escapeHtml(dual.temperature ?? '')}">
                    </div>
                    <div class="stsc-field">
                        <label for="stsc_dual_top_p">Top P</label>
                        <input id="stsc_dual_top_p" class="text_pole" type="number" min="0" max="1" step="any" placeholder="供应商默认" value="${escapeHtml(dual.topP ?? '')}">
                    </div>
                    <div class="stsc-field">
                        <div class="stsc-help-label-row"><label for="stsc_dual_reasoning_effort">思考强度</label> ${uiHelp("思考强度", `<p>留空表示不发送该参数。温度影响随机性，Top P 影响候选范围，通常只调其中一个；它们不等于思考预算。部分 GPT 推理模型和新版 Claude 不接受采样参数，遇到参数错误请先留空。</p><p>${dual.provider === 'gemini'
                    ? 'Google 官方地址选择思考档位后，生成请求改走 Google 官方 OpenAI 兼容接口；默认档仍走原生接口。第三方原生代理请保留默认，或自行配置其兼容地址。低档不等于关闭思考。'
                    : reasoningOptions(dual).length
                        ? '思考档位通过 reasoning_effort 发送；仅支持该字段的模型／中转有效，不支持时请选默认。'
                        : '此供应商暂不提供思考档位透传，使用供应商默认；不会发送无效档位。'}</p>`)}</div>
                        <select id="stsc_dual_reasoning_effort" class="text_pole" ${reasoningOptions(dual).length ? '' : 'disabled'}>
                            <option value="">供应商默认</option>
                            ${reasoningOptions(dual).map(value => `<option value="${value}" ${dual.reasoningEffort === value ? 'selected' : ''}>${({ low: '低', medium: '中', high: '高' })[value]}</option>`).join('')}
                        </select>
                    </div>
                </div>


                <button id="stsc_dual_reset_parameters" class="menu_button stsc-small-button" type="button">恢复默认参数（8192 Token）</button>
            </details>

            <details class="stsc-dual-branch-card stsc-advanced-settings">
                <summary class="stsc-section-title">附加提示词（可选）</summary>
            <div class="stsc-field">
                <div class="stsc-help-label-row"><label for="stsc_dual_preamble">前置附加提示词（可选）</label> ${uiHelp("前置附加提示词（可选）", `<p>默认留空，仅放在副 API 自检系统提示的开头，不直接发送给正文 API。不内置破限词，也不保证解除供应商限制；请勿填写密钥，勿要求改变插件的 XML 输出格式。</p>`)}</div>
                <textarea id="stsc_dual_preamble" class="text_pole" rows="5" placeholder="可填写自检模型的补充要求；不需要时留空。">${escapeHtml(dual.preamble || '')}</textarea>

            </div>
            </details>

            <div class="stsc-grid-3" style="margin-top:10px">
                <div class="stsc-field">
                    <div class="stsc-help-label-row"><label for="stsc_dual_max_tokens">自检最大回复长度</label> ${uiHelp("自检最大回复长度", `<p>单位：Token，默认8192。思考模型可能把思考与最终回答合计在内；提高上限可能增加用量。已有自定义值保留。</p>`)}</div>
                    <input id="stsc_dual_max_tokens" class="text_pole" type="number" min="256" max="12000" step="128" value="${Math.round(dual.maxTokens)}">

                </div>
                <div class="stsc-field">
                    <div class="stsc-help-label-row"><label>自检API读取聊天范围</label> ${uiHelp("自检API读取聊天范围", `<p>“一轮”指一组用户消息与AI回复；当前用户刚发送的消息会额外加入。</p>`)}</div>
                    <select id="stsc_dual_context_mode" class="text_pole">
                        <option value="recent5" ${dual.contextMode === 'recent5' ? 'selected' : ''}>最近5轮（默认）</option>
                        <option value="custom" ${dual.contextMode === 'custom' ? 'selected' : ''}>自定义轮数</option>
                        <option value="all" ${dual.contextMode === 'all' ? 'selected' : ''}>全部聊天</option>
                    </select>

                </div>
                <div id="stsc_dual_custom_turns_wrap" class="stsc-field ${customTurnsVisible ? '' : 'stsc-field-disabled'}">
                    <label>自定义轮数</label>
                    <input id="stsc_dual_custom_turns" class="text_pole" type="number" min="1" max="100" value="${Math.round(dual.customTurns)}" ${customTurnsVisible ? '' : 'disabled'}>
                </div>
            </div>

            <div class="stsc-help-label-row" style="margin-top:12px"><label class="checkbox_label">
                <input id="stsc_dual_stream" type="checkbox" ${dual.stream !== false ? 'checked' : ''}>
                独立自检API使用流式请求（推荐）</label> ${uiHelp("独立自检API使用流式请求（推荐）", `<p>默认开启，可随API配置保存。边接收边等待，完整接收后才提交自检结论；不是逐字显示答案。不支持流式的接口可关闭。</p>`)}</div>


            <div class="stsc-grid-2" style="margin-top:10px">
                <div class="stsc-field">
                    <div class="stsc-help-label-row"><label>${dual.stream !== false ? '流式无数据等待时间（秒）' : '单次请求等待时间（秒）'}</label> ${uiHelp("等待时间与后台保护", `<p>可设60～900秒，默认150秒。思考较慢时可先试300或600秒，修改后点击顶部“保存更改”；此值随API配置保存，首次请求和最多一次精简重试都使用同一等待时间，不再把重试限制为60秒。</p><p>流式：收到数据就重新计算无数据等待，每次请求的前台总等待上限为设置值的3倍。非流式：每次请求按设置的总时长等待。连接测试只发简短消息，不能保证实际自检也同样快；延长插件等待不能修复接口或中转商提前断连。</p><p>副API生成已自动开启后台保护：后台时间不计入前台超时，后台累计最多等待10分钟，返回后至少留15秒接收数据。此保护不作用于连接测试，也不能防止系统冻结、关闭网页或主API断连；生成时尽量保持酒馆在前台且不要锁屏。</p>`)}</div>
                    <input id="stsc_dual_timeout_seconds" class="text_pole" type="number" min="${STSC_DUAL_TIMEOUT_MIN}" max="${STSC_DUAL_TIMEOUT_MAX}" step="1" value="${normalizeDualApiTimeout(dual.timeoutSeconds)}">



                </div>
                <div class="stsc-field">
                    <label>瞬时错误补救</label>
                    <div class="stsc-help-label-row"><label class="checkbox_label"><input id="stsc_dual_retry_transient" type="checkbox" ${dual.retryTransient ? 'checked' : ''}> 自动精简重试一次</label> ${uiHelp("自动精简重试一次", `<p>用于超时、限流、服务器异常、网络中断、完全没有可用自检答案或缺少复盘。已有部分答案时，漏题／缺依据只标记缺项，不因此重试、回退或停止。认证失败不重试；切后台后断连也不自动重发副API。</p>`)}</div>

                </div>
            </div>

            <div class="stsc-inline-note">聊天正文读取 ${uiHelp('聊天正文读取说明', `<div class="stsc-dual-regex-note" style="margin-top:10px">
                <b>聊天正文读取说明</b>
                <span>自检API读取的是经过酒馆当前全局正则与角色局部出站正则处理后的聊天内容，与酒馆主API看到的正文保持一致。</span>
            </div>`)}</div>

            <div class="stsc-dual-branch-card" style="margin-top:12px">
                <div class="stsc-help-label-row"><label class="checkbox_label stsc-strong-checkbox">
                    <input id="stsc_dual_transform_format" type="checkbox" ${dual.transformFormat ? 'checked' : ''}>
                    将自检格式转化为强力规范</label> ${uiHelp('强力规范', `<div class="stsc-dual-branch-grid">
                    <div class="stsc-dual-branch ${!dual.transformFormat ? 'is-active' : ''}">
                        <b>不勾选</b>
                        <span>把问题、答案与依据原样作为 <code>Assistant role</code> 临时交给酒馆主API。</span>
                    </div>
                    <div class="stsc-dual-branch ${dual.transformFormat ? 'is-active' : ''}">
                        <b>勾选后</b>
                        <span>插件把自检答案包装成更明确的执行规范，再作为 <code>System role</code> 临时交给酒馆主API。</span>
                    </div>
                </div><p>自检和规范只用于本轮，不写入正式聊天记录；此转换在本地完成，不增加一次API调用。</p>`)}</div>


                <div class="stsc-help-label-row" style="margin-top:12px"><label class="checkbox_label stsc-strong-checkbox">
                    <input id="stsc_previous_review" type="checkbox" ${dual.previousReview ? 'checked' : ''}>
                    开启上一轮复盘</label> ${uiHelp("开启上一轮复盘", `<p>仅双API支持；检查上一轮自检与正文的疑似偏差。复盘结果只作为线索，不会自动修改剧情。</p>`)}</div>

                <div class="stsc-help-label-row" style="margin-top:8px"><label class="checkbox_label">
                    <input id="stsc_review_content_only" type="checkbox" ${dual.reviewContentOnly ? 'checked' : ''} ${!dual.previousReview ? 'disabled' : ''}>
                    过滤标签：复盘仅发送 &lt;content&gt; 内的正文</label> ${uiHelp("过滤正文标签", `<p>不勾选：保留上一轮完整消息。勾选：只提取完整的 &lt;content&gt;…&lt;/content&gt; 内容，多个正文段按顺序合并；找不到正文时提示无法核对，不回退全文。仅影响副API的复盘正文及聊天中对应的上一轮消息，不修改聊天记录；仍沿用现有长度上限。</p>`)}</div>

            </div>

            <div class="stsc-grid-2" style="margin-top:12px">
                <div class="stsc-field">
                    <label>自检API失败时</label>
                    <select id="stsc_dual_failure_mode" class="text_pole">
                        <option value="fallback_single" ${dual.failureMode === 'fallback_single' ? 'selected' : ''}>自动退回单API调用，继续生成正文</option>
                        <option value="stop" ${dual.failureMode === 'stop' ? 'selected' : ''}>停止本轮生成并提示错误</option>
                    </select>
                </div>
                <div class="stsc-inline-note">双API资料库说明 ${uiHelp('资料库在双API模式下', `<div class="stsc-dual-library-note">
                    <b>资料库在双API模式下</b>
                    <span>资料库自动问题会改成“自包含规则型问题”，要求自检API说清楚正文具体该怎么写、怎么遵照；酒馆主API即使没有直接读取资料原文，也能看懂答案。</span>
                </div>`)}</div>
            </div>
        </div>

        <div class="stsc-section">
            <div class="stsc-section-title">自检与快捷指令默认注入位置 ${uiHelp("自检与快捷指令默认注入位置", `<p>默认使用“聊天深度0 / System”，使自检要求靠近本轮回复，也兼容没有主提示词槽位的预设。旧版默认“系统最前 / 0 / System”会迁移一次，自定义位置保留；可手动改回，但相对位置依赖预设的主提示词槽位。此设置不改变模型的思考参数。</p>`)}</div>

            <div class="stsc-grid-3" style="margin-top:10px">
                <div class="stsc-field"><label>位置</label><select id="stsc_injection_position" class="text_pole">
                    <option value="before" ${settings.injection.position === 'before' ? 'selected' : ''}>系统最前</option>
                    <option value="prompt" ${settings.injection.position === 'prompt' ? 'selected' : ''}>主提示词内</option>
                    <option value="chat" ${settings.injection.position === 'chat' ? 'selected' : ''}>聊天深度（推荐）</option>
                </select></div>
                <div class="stsc-field"><label>深度（0～20）</label><input id="stsc_injection_depth" class="text_pole" type="number" min="0" max="20" value="${settings.injection.depth}"></div>
                <div class="stsc-field"><label>角色</label><select id="stsc_injection_role" class="text_pole">
                    <option value="system" ${settings.injection.role === 'system' ? 'selected' : ''}>System</option>
                    <option value="user" ${settings.injection.role === 'user' ? 'selected' : ''}>User</option>
                    <option value="assistant" ${settings.injection.role === 'assistant' ? 'selected' : ''}>Assistant</option>
                </select></div>
            </div>
        </div>
        <div class="stsc-section stsc-quiet-section"><div class="stsc-section-title">上下文与标签 ${uiHelp('上下文处理', `<div>插件不会在流式生成期间添加整段遮罩。建议使用 README 中提供的正则，仅隐藏 &lt;stsc_self_check&gt; 标签内的自检内容。</div>
            <div>生成完成后，插件会提取自检并从聊天正文中剥离。自检不会随聊天正文发给下一轮主API；开启双API复盘时，会将上一轮自检与正文提供给自检API。</div>
            <div class="stsc-code-note">&lt;stsc_self_check&gt;…&lt;/stsc_self_check&gt; → 正则隐藏并由插件保存
结束标签之后 → 正常流式正文</div>`)}</div></div>
        <div class="stsc-section">
            <div class="stsc-section-title">更新提示</div>
            <div class="stsc-help-label-row"><label class="checkbox_label"><input id="stsc_update_notices_enabled" type="checkbox" ${settings.updateNotice?.enabled !== false ? 'checked' : ''}> 开启更新提示</label> ${uiHelp("开启更新提示", `<p>开启：每个新版本主动弹窗提示一次；未更新前，魔法棒入口和左上角版本号持续显示红点。</p><p>关闭：不主动弹窗；两个入口各提示一次，点击对应入口后该红点消失，刷新也不再提示同一版本。下个新版本重新提示。</p><p>保存更改后生效。关闭提醒不会关闭更新检查，仍可点击版本号手动查看和更新。</p>`)}</div>



        </div>
        ${devMigrationSettingsHtml()}
    `);

    if (dualVisible) {
        setTimeout(() => {
            updateDualApiModelControl();
        }, 0);
    }
}

function renderAppearanceTab() {
    const settings = getUiSettings();
    $('#stsc_tab_appearance').html(`
        <div class="stsc-section">
            <div class="stsc-palette-heading">
                <div class="stsc-section-title">主题与颜色</div>
                <div class="stsc-mode-options" role="radiogroup" aria-label="明暗模式">
                    <label><input type="radio" name="stsc_mode" value="day" ${settings.appearance.themeMode !== 'night' ? 'checked' : ''}><span><svg class="stsc-line-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5"/></svg>日间</span></label>
                    <label><input type="radio" name="stsc_mode" value="night" ${settings.appearance.themeMode === 'night' ? 'checked' : ''}><span><svg class="stsc-line-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14A8.5 8.5 0 0 1 10 4a8.4 8.4 0 1 0 10 10Z"/></svg>夜间</span></label>
                </div>
            </div>
            <div class="stsc-theme-options" role="radiogroup" aria-label="插件配色">
                ${STSC_THEMES.map(theme => `<label>
                    <input type="radio" name="stsc_theme" value="${theme.id}" ${settings.appearance.theme === theme.id ? 'checked' : ''}>
                    <span><i aria-hidden="true"></i>${theme.name}</span>
                </label>`).join('')}
            </div>
        </div>
        <div class="stsc-section">
            <div class="stsc-section-title">悬浮按钮</div>
            <label class="checkbox_label"><span class="stsc-signal ${settings.appearance.floatingEnabled ? 'is-on' : 'is-off'}"></span><input id="stsc_floating_enabled" type="checkbox" ${settings.appearance.floatingEnabled ? 'checked' : ''}> 显示悬浮按钮</label>
            <div class="stsc-floating-customizer">
                <div class="stsc-field stsc-range-field"><div class="stsc-help-label-row"><label for="stsc_floating_opacity">静置时不透明度 <span id="stsc_floating_opacity_value">${Math.round(settings.appearance.floatingOpacity * 100)}%</span></label>${uiHelp('悬浮图标', '<p>数值越低，平时的图标越淡。鼠标悬停、按住、拖动或用键盘选中时，图标会完全显现。不会改变已打开的悬浮窗或提醒角标。</p>')}</div><input id="stsc_floating_opacity" type="range" min="10" max="100" step="1" value="${Math.round(settings.appearance.floatingOpacity * 100)}"></div>
                <div class="stsc-field stsc-range-field"><label>按钮大小 <span id="stsc_floating_button_size_value">${Math.round(settings.appearance.floatingButtonSize)}px</span></label><input id="stsc_floating_button_size" type="range" min="34" max="50" step="2" value="${Math.round(settings.appearance.floatingButtonSize)}"></div>
            </div>
        </div>
        <div class="stsc-section">
            <div class="stsc-section-title">悬浮窗口</div>
            <div class="stsc-floating-customizer">
                <div class="stsc-field"><label>样式</label><select id="stsc_floating_style" class="text_pole"><option value="theme" ${settings.appearance.floatingStyle === 'theme' ? 'selected' : ''}>跟随插件主题</option><option value="glass" ${settings.appearance.floatingStyle === 'glass' ? 'selected' : ''}>磨砂玻璃</option><option value="solid" ${settings.appearance.floatingStyle === 'solid' ? 'selected' : ''}>纯色卡片</option><option value="minimal" ${settings.appearance.floatingStyle === 'minimal' ? 'selected' : ''}>轻量极简</option></select></div>
                <div class="stsc-field stsc-range-field"><label>宽度 <span id="stsc_floating_width_value">${Math.round(settings.appearance.floatingWidth)}px</span></label><input id="stsc_floating_width" type="range" min="300" max="680" step="10" value="${Math.round(settings.appearance.floatingWidth)}"></div>
                <div class="stsc-field stsc-range-field"><div class="stsc-help-label-row"><label>高度 <span id="stsc_floating_height_value">${Math.round(settings.appearance.floatingHeight)}px</span></label> ${uiHelp("移动端悬浮窗", `<p>移动端会自动限制在安全区域内；悬浮按钮拖到左右边缘后仅收起一小部分，按钮位置会持续保存。</p>`)}</div><input id="stsc_floating_height" type="range" min="300" max="820" step="10" value="${Math.round(settings.appearance.floatingHeight)}"></div>
            </div>

        </div>`);
}


function releaseNotes(info) {
    const items = Array.isArray(info?.notes) ? info.notes : info?.changes;
    return Array.isArray(items) ? items.filter(item => typeof item === 'string' && item.trim()).slice(0, 30) : [];
}

function releaseChangesHtml(info) {
    const changes = releaseNotes(info);
    if (!changes.length) return '<div class="stsc-muted">暂无详细更新说明。</div>';
    return `<ul class="stsc-release-change-list">${changes.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`;
}

function renderUpdatesTab() {
    const hasUpdate = updateCheckState === 'available';
    const remoteVersionLabel = updateAvailableVersion && compareVersions(updateAvailableVersion, STSC_VERSION) > 0
        ? `v${escapeHtml(updateAvailableVersion)}`
        : '远程有新提交';
    let remoteHtml = '';
    if (updateCheckState === 'checking') {
        remoteHtml = '<div class="stsc-update-state"><i class="fa-solid fa-spinner fa-spin"></i> 正在检查远程版本……</div>';
    } else if (updateCheckState === 'updating') {
        remoteHtml = '<div class="stsc-update-state"><i class="fa-solid fa-spinner fa-spin"></i> 正在拉取并安装新版本，请不要关闭页面……</div>';
    } else if (hasUpdate) {
        const remote = latestRemoteReleaseInfo || { version: updateAvailableVersion, changes: [] };
        remoteHtml = `
            <div class="stsc-update-card is-available">
                <div class="stsc-update-card-head">
                    <div><div class="stsc-update-kicker">发现新版本</div><div class="stsc-update-version">${remoteVersionLabel}</div></div>
                    <button class="menu_button stsc-primary-button" type="button" data-action="update-plugin-now" data-dialog-action="update-plugin-now"><i class="fa-solid fa-download"></i> 立即更新</button>
                </div>
                ${remote.title ? `<div class="stsc-release-title">${escapeHtml(remote.title)}</div>` : ''}
                ${releaseChangesHtml(remote)}
                <div class="stsc-muted" style="margin-top:8px">更新完成后页面会自动刷新。更新前请先保存当前未保存的插件设置。</div>
            </div>`;
    } else if (updateCheckState === 'error') {
        const diagnosticHtml = updateCheckDiagnostics.length
            ? `<ul class="stsc-release-change-list">${updateCheckDiagnostics.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`
            : '';
        const directButton = installedExtensionGitState === 'non_git'
            ? ''
            : '<button class="menu_button stsc-primary-button" type="button" data-action="update-plugin-direct" data-dialog-action="update-plugin-direct"><i class="fa-solid fa-download"></i> 跳过检查，直接尝试更新</button>';
        remoteHtml = `<div class="stsc-update-card is-error">
            <b>这次没有查到远程版本</b>
            <div style="margin-top:7px">${escapeHtml(updateCheckError || '插件没有从远程网络或酒馆自身接口拿到更新结果。')}</div>
            ${diagnosticHtml}
            <div class="stsc-toolbar" style="margin-top:10px">
                ${directButton}
                <button class="menu_button" type="button" data-action="open-sillytavern-extensions" data-dialog-action="open-sillytavern-extensions"><i class="fa-solid fa-puzzle-piece"></i> 打开酒馆扩展页面</button>
            </div>
        </div>`;
    } else {
        remoteHtml = '<div class="stsc-update-card is-latest"><b>当前已经是最新版本。</b><div class="stsc-muted">插件启动、打开管理器以及后台定时检查时都会自动检测新版本。</div></div>';
    }

    $('#stsc_tab_updates').html(`
        <div class="stsc-section">
            <div class="stsc-section-title">当前版本</div>
            <div class="stsc-current-version-row">
                <div><div class="stsc-update-kicker">已安装</div><div class="stsc-update-version">v${escapeHtml(STSC_RELEASE_INFO.version)}</div></div>
                <button class="menu_button" type="button" data-action="check-plugin-update" data-dialog-action="check-plugin-update"><i class="fa-solid fa-rotate"></i> 立即检查更新</button>
            </div>
            <div class="stsc-release-title">${escapeHtml(STSC_RELEASE_INFO.title)}</div>
            <div class="stsc-muted">发布日期：${escapeHtml(STSC_RELEASE_INFO.releasedAt)}</div>
            ${releaseChangesHtml(STSC_RELEASE_INFO)}
        </div>
        <div class="stsc-section">
            <div class="stsc-section-title">更新状态</div>
            ${remoteHtml}
        </div>
        <div class="stsc-section">
            <div class="stsc-section-title">更新提醒说明</div>
            <div>可在“插件设置 → 更新提示”关闭主动弹窗。关闭后两个入口的红点分别看过一次就会消失，新版本到来后重新提示。</div>
            <div class="stsc-muted" style="margin-top:6px">开启时每个新版本弹一次，红点保留到更新完成。无论是否开启提醒，都可以在这里手动检查和安装更新。</div>
        </div>
    `);
    const versionDialogOpen = !$('#stsc_dialog_overlay').hasClass('stsc-hidden')
        && $('#stsc_dialog_title').text() === '版本更新';
    if (versionDialogOpen) $('#stsc_dialog_body').html($('#stsc_tab_updates').html());
}

function renderHeaderUpdateBadge() {
    $('#stsc_version_button').toggleClass('has-notice', shouldShowUpdateBadge('header'));
    const menuBadge = shouldShowUpdateBadge('menu');
    const $button = $('#stsc_extensions_menu_button');
    $button.toggleClass('stsc-has-update', menuBadge);
    $button.find('.stsc-menu-update-badge').remove();
    if (menuBadge) $button.append('<span class="stsc-menu-update-badge" title="有可用更新" aria-label="有可用更新"></span>');
}

function currentUpdateNoticeKey() {
    if (updateAvailableVersion && compareVersions(updateAvailableVersion, STSC_VERSION) > 0) return updateAvailableVersion;
    // Older ST returns only the installed commit, not a remote commit identifier.
    return gitUpdateAvailable ? 'git:' + STSC_VERSION : '';
}

function shouldShowUpdateBadge(surface) {
    const key = currentUpdateNoticeKey();
    const notice = normalizeSettings()?.updateNotice;
    return Boolean(key && notice && (notice.enabled || notice[surface === 'menu' ? 'menuSeenVersion' : 'headerSeenVersion'] !== key));
}

function markUpdateNoticeViewed(surface) {
    const key = currentUpdateNoticeKey();
    const notice = normalizeSettings()?.updateNotice;
    if (!key || !notice || notice.enabled) return;
    const field = surface === 'menu' ? 'menuSeenVersion' : 'headerSeenVersion';
    if (notice[field] !== key) {
        notice[field] = key;
        saveSettings();
    }
    renderHeaderUpdateBadge();
}

function renderLogBadge() {
    const settings = normalizeSettings();
    const unread = settings?.logs?.some(item => Number(item.timestamp) > settings.logLastViewedAt && ['error', 'warning'].includes(item.level));
    $('#stsc_log_button').toggleClass('has-notice', Boolean(unread));
}

function openVersionDialog() {
    markUpdateNoticeViewed('header');
    renderUpdatesTab();
    openDialog('版本更新', $('#stsc_tab_updates').html(), '<button class="menu_button" type="button" data-dialog-action="cancel">关闭</button>');
}

function runtimeLogHtml(item) {
    const labels = { error: '失败', warning: '需要留意', info: '正常' };
    const helpIds = getLogHelpIds(item);
    const canView = ['warning', 'error'].includes(item.level) || helpIds.length;
    return `<article class="stsc-log-item is-${escapeHtml(item.level || 'info')}" data-log-id="${escapeHtml(item.id)}">
        <div class="stsc-log-head"><b>${escapeHtml(item.level === 'info' && helpIds.length ? '提示' : labels[item.level] || '记录')}｜${escapeHtml(item.stage || '运行')}</b><time>${new Date(item.timestamp).toLocaleString()}</time></div>
        <div>${escapeHtml(item.message || '')}</div>${item.handling ? `<div class="stsc-muted">处理：${escapeHtml(item.handling)}</div>` : ''}
        <div class="stsc-log-actions">${canView ? `<button class="menu_button stsc-small-button" type="button" data-dialog-action="view-log-help" data-log-id="${escapeHtml(item.id)}">查看原因与处理</button>` : ''}
        <button class="menu_button stsc-small-button" type="button" data-dialog-action="delete-log" data-log-id="${escapeHtml(item.id)}">删除</button></div>
    </article>`;
}

function openLogDialog() {
    const settings = normalizeSettings();
    settings.logLastViewedAt = Date.now();
    saveSettings();
    renderLogBadge();
    const list = settings.logs.length ? settings.logs.map(runtimeLogHtml).join('') : '<div class="stsc-empty">还没有运行记录。完成一次角色回复或手动检查更新后，这里会显示结果。</div>';
    openDialog('运行日志', `<div class="stsc-log-summary">成功、部分完成和失败都会记录。日志会写明时间、角色卡、运行模式、完成题数、正文与API情况；本地最多保留最近 ${STSC_LOG_LIMIT} 条，且不会记录API密钥。</div><div class="stsc-log-list">${list}</div>`,
        '<button class="menu_button" type="button" data-dialog-action="open-error-help">查看常见报错</button><button class="menu_button" type="button" data-dialog-action="clear-runtime-cache">清理缓存</button><button class="menu_button" type="button" data-dialog-action="export-logs">导出日志</button><button class="menu_button stsc-danger-button" type="button" data-dialog-action="ask-clear-logs">清除日志</button>');
}

function renderErrorHelpResults() {
    if (!errorHelpState) return;
    const { query, targetIds } = errorHelpState;
    const entries = query.trim() ? searchErrorHelp(query)
        : targetIds.length ? COMMON_ERROR_HELP.filter(item => targetIds.includes(item.id)) : searchErrorHelp('');
    const expanded = Boolean(query.trim() || targetIds.length);
    $('#stsc_error_help_count').text(`找到 ${entries.length} 条／共 ${COMMON_ERROR_HELP.length} 条`);
    $('#stsc_error_help_results').html(entries.length ? entries.map(item => `
        <details class="stsc-error-help-card" data-help-id="${item.id}" ${expanded ? 'open' : ''}>
            <summary><span class="stsc-help-number">${String(item.id).padStart(2, '0')}</span><b>${escapeHtml(item.title)}</b></summary>
            <dl><dt>适用</dt><dd>${escapeHtml(item.mode)}</dd>
                <dt>影响</dt><dd>${escapeHtml(item.impact)}</dd>
                <dt>原因</dt><dd>${escapeHtml(item.cause)}</dd>
                <dt>处理</dt><dd>${escapeHtml(item.action)}</dd></dl>
        </details>`).join('') : '<div class="stsc-empty">没有匹配的标题。请输入编号（如47）或标题关键词。适用、影响、原因、处理内容不参与搜索。</div>');
}

function openErrorHelpDialog(logId = '') {
    const item = logId ? normalizeSettings().logs.find(log => log.id === logId) : null;
    const ids = item ? getLogHelpIds(item) : [];
    const query = ids.length === 1 ? String(ids[0]) : '';
    const notice = logId ? item
        ? ids.length ? `已定位本条日志的相关说明：${ids.map(id => String(id).padStart(2, '0')).join('、')}。多个编号可能分别说明原因与回退/停止结果，不代表唯一诊断。`
            : '这条日志的信息不足，无法精确匹配。请按下方编号或标题搜索；不会替你猜定原因。'
        : '这条日志已不存在，请按编号或标题查找。' : '';
    openDialog('常见报错与处理', `<div class="stsc-error-help">
        <div class="stsc-error-help-search">
            <label for="stsc_error_help_search">搜索编号或标题关键词</label>
            <input id="stsc_error_help_search" class="text_pole" type="search" value="${escapeHtml(query)}" placeholder="例如：47、检查更新、没有自检标签" autocomplete="off">
            <div class="stsc-muted">只搜索编号和标题，不搜索说明正文；可用下方按钮查看全部。点击标题展开。</div>
            <div id="stsc_error_help_count" class="stsc-muted" aria-live="polite"></div>
        </div>
        ${notice ? `<div class="stsc-help-notice">${escapeHtml(notice)}</div>` : ''}
        <details class="stsc-help-notes"><summary>阅读须知：这些提示不全是严重故障</summary>
            <p>52条是排查分类，不是52种严重故障。原因是可能性，不是已确定的诊断；设置修改后需保存。</p>
            <p>副API失败时，选择回退会由主API继续尝试自检和正文；选择停止则本轮不继续正文。连接测试通过不保证实际自检一定成功。</p>
            <p>格式修复后答案和正文正常，或重复自检已经清理干净时，通常可以继续使用。复盘缺失只影响复盘，不能一概说自检也失败。</p>
            <p>接口类主要指插件副API；单API主接口的同类故障通常由酒馆提示。反馈请附插件版本、模式、供应商选项、模型和报错截图；不要发送密钥，私密聊天请遮挡。重装前先备份，不要直接清空数据。</p>
        </details>
        <div id="stsc_error_help_results"></div>
    </div>`, '<button class="menu_button" type="button" data-dialog-action="return-to-logs">返回日志</button><button class="menu_button" type="button" data-dialog-action="show-all-error-help">清空搜索／查看全部</button><button class="menu_button" type="button" data-dialog-action="cancel">关闭</button>');
    errorHelpState = { query, targetIds: ids, logId };
    $('#stsc_dialog_body').scrollTop(0);
    renderErrorHelpResults();
}

function exportRuntimeLogs() {
    const payload = JSON.stringify({ exportedAt: new Date().toISOString(), version: STSC_VERSION, logs: normalizeSettings().logs }, null, 2);
    const url = URL.createObjectURL(new Blob([payload], { type: 'application/json;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url; anchor.download = `墨提斯之镜-运行日志-${new Date().toISOString().slice(0, 10)}.json`; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function renderFloatingInstructionPage() {
    const runtimeSettings = normalizeSettings();
    const instructions = runtimeSettings.temporaryInstructions;
    $('#stsc_floating_title').text('快捷指令');
    $('#stsc_floating_subtitle').text('选择临时一轮或常开');

    if (!instructions.length) {
        $('#stsc_floating_content').html('<div class="stsc-empty">还没有保存快捷指令。请先在完整管理器中创建并保存。</div>');
        return;
    }

    const html = instructions.map(instruction => {
        const mode = instructionActivationMode(instruction.id, runtimeSettings);
        const empty = !String(instruction.content || '').trim();
        const preview = empty ? '内容为空，请先到完整管理器编辑。' : String(instruction.content).trim();
        return `
            <div class="stsc-floating-instruction-card" data-floating-temp-id="${escapeHtml(instruction.id)}" data-activation="${mode}">
                <div class="stsc-floating-instruction-head">
                    <div class="stsc-floating-instruction-name">${escapeHtml(instruction.name)}</div>
                    <select class="text_pole stsc-floating-instruction-mode" data-floating-instruction-mode aria-label="${escapeHtml(instruction.name)}的启用方式" ${empty ? 'disabled' : ''}>
                        <option value="off" ${mode === 'off' ? 'selected' : ''}>关闭</option>
                        <option value="once" ${mode === 'once' ? 'selected' : ''}>临时一轮</option>
                        <option value="always" ${mode === 'always' ? 'selected' : ''}>常开</option>
                    </select>
                </div>
                <div class="stsc-floating-instruction-preview ${empty ? 'is-empty' : ''}">${escapeHtml(preview)}</div>
            </div>`;
    }).join('');
    $('#stsc_floating_content').html(`<div class="stsc-floating-instruction-list">${html}</div>`);
}

function renderFloatingBadge() {
    // 插件关闭期间不显示错误红点，避免历史记录被误认为当前仍在检测。
    if (!getUiSettings()?.enabled) {
        $('#stsc_floating_badge').addClass('stsc-hidden').text('');
        return;
    }

    const latest = getLatestResult();
    const hasUnreadIssue = latestHasUnreadIssue(latest);
    $('#stsc_floating_badge')
        .toggleClass('stsc-hidden', !hasUnreadIssue)
        .text(['format_error', 'dual_partial'].includes(latest?.status) ? '⚠' : '!');
}

function renderFloatingCheckPage() {
    const latest = getLatestResult();
    $('#stsc_floating_title').text('最新一轮自检');

    if (!latest) {
        $('#stsc_floating_subtitle').text('还没有自检记录');
        $('#stsc_floating_content').html('<div class="stsc-empty">完成一次角色回复后，这里会显示最新一轮自检问答。</div>');
        return;
    }

    $('#stsc_floating_subtitle').text(`${new Date(latest.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${latest.characterName || '当前聊天'}`);
    const issues = (latest.formatIssues || []).length
        ? `<details class="stsc-floating-issues"><summary class="stsc-status-warning">${latest.status === 'dual_partial' ? '缺项与格式提示' : '格式提示'}（${latest.formatIssues.length}）</summary>${latest.formatIssues.map(x => `<div>${escapeHtml(x)}</div>`).join('')}</details>`
        : '';
    const answers = (latest.answers || []).length
        ? latest.answers.map((answer, index) => {
            const state = !answer.answer ? '未回答' : answer.requireEvidence && !answer.evidence ? '缺依据' : '已回答';
            return `<details class="stsc-floating-answer"><summary><span class="stsc-floating-q">Q${index + 1}</span><span class="stsc-floating-question-preview">${escapeHtml(answer.question || '未命名问题')}</span><span class="stsc-floating-answer-state ${state === '已回答' ? '' : 'is-incomplete'}">${state}</span></summary>${renderAnswerCard(answer, index)}</details>`;
        }).join('')
        : `<div class="stsc-test-result">${escapeHtml(latest.rawCheck || '没有可显示的自检内容。')}</div>`;
    $('#stsc_floating_content').html(`<div class="stsc-floating-result-summary"><span class="stsc-status-pill ${statusClass(latest.status)}">${escapeHtml(statusText(latest.status))}</span><span>${latest.answeredCount || 0}/${latest.expectedCount || 0} 题</span>${latest.answers?.length > 1 ? '<button type="button" class="stsc-floating-expand" data-floating-expand>展开全部</button>' : ''}</div>${issues}${answers}`);
}

function renderFloatingReviewPage() {
    const settings = normalizeSettings();
    const latest = getLatestResult();
    const review = latest?.previousReview || null;
    $('#stsc_floating_title').text('复盘线索');
    if (settings.mode !== 'dual_api' || !settings.dualApi.previousReview) {
        $('#stsc_floating_subtitle').text('当前未启用');
        $('#stsc_floating_content').html('<div class="stsc-empty"><b>上一轮复盘未开启</b><br><br>前往“插件设置 → 双API增强”开启。复盘仅在双API模式下运行。</div>');
        return;
    }
    if (!review) {
        if (latest && latest.mode !== 'dual_api') {
            $('#stsc_floating_subtitle').text('上一轮未完成双API');
            $('#stsc_floating_content').html('<div class="stsc-empty">上一轮实际使用了单API，通常是独立自检API失败后自动回退，因此没有生成复盘。请查看运行日志中的“自检API”记录。</div>');
        } else {
            $('#stsc_floating_subtitle').text('已记录首轮，等待下一轮复盘');
            $('#stsc_floating_content').html('<div class="stsc-empty">当前已有一轮可作为复盘来源。请再完成一轮双API正文生成；下一轮自检会先复盘本轮，再进行新的自检。</div>');
        }
        return;
    }
    if (review.status === 'content_missing') {
        $('#stsc_floating_subtitle').text('本轮复盘已跳过：未找到正文标签');
        $('#stsc_floating_content').html(`<div class="stsc-empty">${escapeHtml(review.reason)}<br><br>请让正文使用完整的 &lt;content&gt; 标签；若希望按完整消息复盘，可关闭“过滤标签”并保存。</div>`);
        return;
    }
    if (review.status === 'missing') {
        $('#stsc_floating_subtitle').text('本轮复盘未按格式返回');
        $('#stsc_floating_content').html(`<div class="stsc-empty"><b>本轮自检与正文已正常完成</b><br><br>${escapeHtml(review.reason || '自检API没有返回可识别的复盘标签。')}<br><br>插件会在下一轮继续尝试；详情可在运行日志中查看。</div>`);
        return;
    }
    $('#stsc_floating_subtitle').text(new Date(review.timestamp).toLocaleString());
    if (review.status === 'ok' || !review.issues?.length) {
        $('#stsc_floating_content').html('<div class="stsc-empty stsc-review-ok"><b>✓ 上一轮未发现明显问题</b></div>');
        return;
    }
    const cards = review.issues.map(issue => `<article class="stsc-review-card">
        <div class="stsc-review-type">${escapeHtml(issue.type || '疑似问题')}</div>
        <div class="stsc-review-description">${escapeHtml(issue.description || '')}</div>
        ${issue.evidence ? `<div class="stsc-review-detail"><b>依据：</b>${escapeHtml(issue.evidence)}</div>` : ''}
        ${issue.suggestion ? `<div class="stsc-review-detail"><b>修复建议：</b>${escapeHtml(issue.suggestion)}</div>` : ''}
        <label class="checkbox_label stsc-review-select"><input type="checkbox" data-review-issue-id="${escapeHtml(issue.id)}" ${issue.selected ? 'checked' : ''}> 下轮修复</label>
    </article>`).join('');
    $('#stsc_floating_content').html(`<div class="stsc-muted stsc-review-note">复盘是AI判断的疑似问题。只有你勾选的线索才会影响下一轮，且只执行一次。</div><div class="stsc-review-list">${cards}</div>`);
}

function renderFloating() {
    const settings = getUiSettings();
    const $root = $('#stsc_floating_root');
    if (!$root.length) return;
    applyTheme(settings);
    applyFloatingAppearance(settings);
    applyFloatingPosition(settings);

    const enabled = Boolean(settings.appearance?.floatingEnabled);
    $root.toggleClass('stsc-hidden', !enabled).attr('aria-hidden', enabled ? 'false' : 'true');
    if (!enabled) {
        const panel = document.getElementById('stsc_floating_panel');
        panel?.style?.removeProperty('display');
        $('#stsc_floating_panel').addClass('stsc-hidden').attr('aria-hidden', 'true');
        return;
    }

    renderFloatingBadge();
    removeLegacyMessageBadges();
    $('#stsc_floating_panel [data-floating-page]').removeClass('active').attr('aria-selected', 'false');
    $(`#stsc_floating_panel [data-floating-page="${floatingPanelPage}"]`).addClass('active').attr('aria-selected', 'true');

    if (floatingPanelPage === 'instructions') {
        renderFloatingInstructionPage();
    } else if (floatingPanelPage === 'review') {
        renderFloatingReviewPage();
    } else {
        renderFloatingCheckPage();
    }

    $('#stsc_floating_open_manager').text(floatingPanelPage === 'instructions' ? '打开指令管理器' : floatingPanelPage === 'review' ? '打开插件设置' : '打开完整管理器');
    const panelOpen = !$('#stsc_floating_panel').hasClass('stsc-hidden');
    if (panelOpen) requestAnimationFrame(layoutFloatingPanel);
    if (panelOpen && floatingPanelPage === 'check') void markLatestIssueViewed();
}

function onReferencePlanChatChanged() {
    const state = referencePlanDialogState;
    renderAll();
    if (state?.mode === 'edit') renderReferencePlansDialog(state.id);
}

function renderAll() {
    if (!initialized) return;
    removeLegacyMessageBadges();
    renderCompact();
    renderManagerSubtitle();
    renderStatusTab();
    renderPresetsTab();
    renderReferencesTab();
    renderTemporaryTab();
    renderSettingsTab();
    renderAppearanceTab();
    renderUpdatesTab();
    renderHeaderUpdateBadge();
    renderLogBadge();
    renderFloating();
    applyTheme(getUiSettings());
    updateSaveState();
}

function openManager(tab = null) {
    void checkForPluginUpdate({ force: true });
    if (!editDraft) beginEditSession();
    const settings = getUiSettings();
    if (tab) settings.ui.activeTab = tab;
    $('#stsc_manager_overlay').removeClass('stsc-hidden').attr('aria-hidden', 'false');
    $('body').addClass('stsc-modal-open');
    performSwitchTab(settings.ui.activeTab || 'status');
    renderAll();
    if ((settings.ui.activeTab || 'status') === 'status') void markLatestIssueViewed();
}

function performCloseManager() {
    closePresetSearch(true);
    closeDialog();
    expandedReferenceIds.clear();
    expandedQuestionIds.clear();
    expandedInstructionIds.clear();
    $('#stsc_manager_overlay').addClass('stsc-hidden').attr('aria-hidden', 'true');
    $('body').removeClass('stsc-modal-open');
    if (editDraft?.ui) {
        normalizeSettings().ui = clone(editDraft.ui);
        saveSettings();
    }
    editDraft = null;
    editDirty = false;
    applyTheme(normalizeSettings());
    renderFloating();
}

function closeManager() {
    requestUnsavedDecision(performCloseManager);
}

function openDialog(title, bodyHtml, footerHtml = '', variant = '') {
    errorHelpState = null;
    referencePlanDialogState = null;
    referenceSourceDialogState = null;
    $('#stsc_dialog_title').text(title || '操作');
    $('#stsc_dialog_body').html(bodyHtml || '');
    $('#stsc_dialog_footer').html(footerHtml || '');
    $('#stsc_dialog_overlay').toggleClass('stsc-compact-confirm', variant === 'unsaved')
        .removeClass('stsc-hidden').attr('aria-hidden', 'false');
    $('body').addClass('stsc-modal-open');
}

function closeDialog() {
    errorHelpState = null;
    referencePlanDialogState = null;
    referenceSourceDialogState = null;
    const hadPendingUnsavedAction = Boolean(pendingUnsavedAction);
    bulkDraft = null;
    pendingUnsavedAction = null;
    pendingDeleteRequest = null;
    $('#stsc_dialog_overlay').addClass('stsc-hidden').attr('aria-hidden', 'true');
    $('#stsc_dialog_title, #stsc_dialog_body, #stsc_dialog_footer').empty();
    if (hadPendingUnsavedAction && initialized) renderAll();
}

function openDeleteConfirmation({ title = '确认删除', message = '确定要删除吗？', detail = '', perform }) {
    pendingDeleteRequest = typeof perform === 'function' ? perform : null;
    const detailHtml = detail
        ? `<div class="stsc-delete-preview">${escapeHtml(detail)}</div>`
        : '';
    openDialog(
        title,
        `<div class="stsc-delete-warning"><b>${escapeHtml(message)}</b><div class="stsc-muted" style="margin-top:7px">删除后仍需点击“保存更改”才会正式保存；在保存前也可以放弃本次修改。</div>${detailHtml}</div>`,
        '<button class="menu_button" type="button" data-dialog-action="cancel">取消</button>' +
        '<button class="menu_button stsc-danger-button" type="button" data-dialog-action="confirm-delete">确认删除</button>'
    );
}

function performSwitchTab(tab) {
    closePresetSearch();
    const settings = getUiSettings();
    settings.ui.activeTab = tab;
    $('.stsc-tab').removeClass('active').attr('aria-selected', 'false');
    $(`.stsc-tab[data-tab="${tab}"]`).addClass('active').attr('aria-selected', 'true');
    $('.stsc-tab-panel').removeClass('active');
    $(`#stsc_tab_${tab}`).addClass('active');
}

function switchTab(tab) {
    const current = getUiSettings().ui.activeTab || 'status';
    if (tab === current) return;
    requestUnsavedDecision(() => {
        performSwitchTab(tab);
        renderAll();
        if (tab === 'status') void markLatestIssueViewed();
    });
}

function normalizePresetName(name) {
    return String(name || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}

function presetNameExists(name, excludeId = '') {
    const normalized = normalizePresetName(name);
    return Boolean(normalized && getUiSettings().presets.some(x => x.id !== excludeId && normalizePresetName(x.name) === normalized));
}

function makeUniquePresetName(baseName) {
    const base = String(baseName || '新自检预设').trim() || '新自检预设';
    if (!presetNameExists(base)) return base;
    let index = 2;
    while (presetNameExists(`${base} ${index}`)) index += 1;
    return `${base} ${index}`;
}

function referenceNameExists(name, excludeId = '') {
    const normalized = normalizePresetName(name);
    return Boolean(normalized && getUiSettings().references.some(reference => reference.id !== excludeId && normalizePresetName(reference.name) === normalized));
}

function makeUniqueReferenceName(baseName) {
    const base = String(baseName || '新参考资料').trim() || '新参考资料';
    if (!referenceNameExists(base)) return base;
    let index = 2;
    while (referenceNameExists(`${base} ${index}`)) index += 1;
    return `${base} ${index}`;
}

function referenceTypeLabel(type) {
    return referenceTypeConfig(type).label;
}

function referencePositionHint(reference) {
    const config = referenceTypeConfig(reference.type);
    if (reference.type === 'style') return '文风默认放在主提示词内，作为持续写作风格使用。';
    if (reference.type === 'restriction') return '限制默认以 System 身份插入聊天深度 0，尽量靠近本轮生成位置以加强注意。';
    return `其他资料默认使用“${positionLabel(config.position)}”，可按需要手动调整。`;
}

function presetKindText(kind) {
    return kind === 'character' ? '角色预设' : '通用预设';
}

function sanitizeExportFileName(name) {
    const cleaned = String(name || '自检预设')
        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
    return cleaned || '自检预设';
}

function makePresetExportPayload(preset) {
    return {
        format: STSC_PRESET_EXPORT_FORMAT,
        formatVersion: STSC_PRESET_EXPORT_VERSION,
        pluginVersion: STSC_VERSION,
        exportedAt: new Date().toISOString(),
        preset: {
            name: preset.name,
            kind: preset.kind,
            enabled: Boolean(preset.enabled),
            questions: preset.questions.map(question => ({
                text: question.text,
                type: question.type,
                length: question.length,
                requireEvidence: Boolean(question.requireEvidence),
                enabled: Boolean(question.enabled),
            })),
        },
    };
}

function downloadPresetFile(preset) {
    if (!preset) {
        toastr.warning('当前没有可以导出的自检预设。', '墨提斯之镜');
        return;
    }

    const payload = makePresetExportPayload(preset);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${sanitizeExportFileName(preset.name)}.stsc-preset.json`;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toastr.success(`已导出“${preset.name}”。`, '墨提斯之镜');
}

function isPlainObject(value) {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function validateImportedPresetPayload(payload) {
    if (!isPlainObject(payload)) throw new Error('文件内容不是有效的预设对象。');
    if (payload.format !== STSC_PRESET_EXPORT_FORMAT) throw new Error('文件不是由墨提斯之镜 插件导出的预设。');
    if (payload.formatVersion !== STSC_PRESET_EXPORT_VERSION) throw new Error('该预设文件版本暂不受支持。');
    if (!isPlainObject(payload.preset)) throw new Error('文件中缺少自检预设内容。');

    const preset = payload.preset;
    const name = typeof preset.name === 'string' ? preset.name.trim() : '';
    if (!name || name.length > 80) throw new Error('预设名称为空或长度异常。');
    if (!['general', 'character'].includes(preset.kind)) throw new Error('预设类型不正确。');
    if (typeof preset.enabled !== 'boolean') throw new Error('预设启用状态格式不正确。');
    if (!Array.isArray(preset.questions) || preset.questions.length > 500) throw new Error('问题列表缺失或数量异常。');

    const questions = preset.questions.map((question, index) => {
        if (!isPlainObject(question)) throw new Error(`第 ${index + 1} 个问题格式不正确。`);
        const text = typeof question.text === 'string' ? question.text.trim() : '';
        if (!text || text.length > 10000) throw new Error(`第 ${index + 1} 个问题内容为空或长度异常。`);
        if (!['open', 'boolean'].includes(question.type)) throw new Error(`第 ${index + 1} 个问题类型不正确。`);
        if (!['brief', 'standard', 'detailed'].includes(question.length)) throw new Error(`第 ${index + 1} 个问题回答程度不正确。`);
        if (typeof question.requireEvidence !== 'boolean') throw new Error(`第 ${index + 1} 个问题的依据选项格式不正确。`);
        if (typeof question.enabled !== 'boolean') throw new Error(`第 ${index + 1} 个问题的启用状态格式不正确。`);
        return {
            text,
            type: question.type,
            length: question.length,
            requireEvidence: question.requireEvidence,
            enabled: question.enabled,
        };
    });

    return {
        name,
        kind: preset.kind,
        enabled: preset.enabled,
        questions,
    };
}

async function importPresetFile(file) {
    if (!file) return;
    if (file.size > STSC_PRESET_IMPORT_MAX_BYTES) {
        toastr.error('格式不匹配：文件过大，无法作为自检预设导入。', '墨提斯之镜');
        return;
    }

    try {
        const text = await file.text();
        let payload;
        try {
            payload = JSON.parse(text.replace(/^\uFEFF/, ''));
        } catch {
            throw new Error('文件不是有效的 JSON 预设文件。');
        }

        const imported = validateImportedPresetPayload(payload);
        const settings = getUiSettings();
        const preset = createPreset(makeUniquePresetName(imported.name), imported.kind);
        preset.enabled = imported.enabled;
        preset.questions = imported.questions.map(question => ({
            id: uid('q'),
            ...question,
        }));
        // 分享文件不携带任何人的角色卡绑定；角色预设导入后需要用户自行绑定。
        preset.boundCharacterKey = '';
        preset.boundCharacterName = '';

        settings.presets.push(preset);
        settings.ui.presetSection = preset.kind;
        if (preset.kind === 'character') settings.ui.editingCharacterPresetId = preset.id;
        else settings.ui.editingGeneralPresetId = preset.id;

        markDirty();
        renderAll();
        const renameNote = preset.name === imported.name ? '' : `；因名称重复，已改名为“${preset.name}”`;
        const bindingNote = preset.kind === 'character' ? '；角色绑定不会随文件导入，请手动绑定当前角色' : '';
        toastr.success(`已导入${presetKindText(preset.kind)}“${preset.name}”，共 ${preset.questions.length} 个问题${renameNote}${bindingNote}。请点击“保存更改”正式保存。`, '墨提斯之镜');
    } catch (error) {
        console.warn('[STSC] 导入自检预设失败：', error);
        toastr.error(`格式不匹配，文件错误或不是本插件导出的自检预设。${error?.message ? ` ${error.message}` : ''}`, '墨提斯之镜', { timeOut: 7000 });
    }
}


function makeReferenceExportPayload(reference) {
    return {
        format: STSC_REFERENCE_EXPORT_FORMAT,
        formatVersion: STSC_REFERENCE_EXPORT_VERSION,
        pluginVersion: STSC_VERSION,
        exportedAt: new Date().toISOString(),
        reference: {
            name: reference.name,
            type: reference.type,
            content: reference.content,
            enabled: Boolean(reference.enabled),
            scope: reference.scope,
            position: reference.position,
            depth: reference.depth,
            role: reference.role,
            addToCheck: Boolean(reference.addToCheck),
            autoQuestion: reference.autoQuestion,
        },
    };
}

function downloadReferenceFile(reference) {
    if (!reference) {
        toastr.warning('没有找到可以导出的参考资料库。', '墨提斯之镜');
        return;
    }

    const payload = makeReferenceExportPayload(reference);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${sanitizeExportFileName(reference.name)}.stsc-reference.json`;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toastr.success(`已导出资料库“${reference.name}”。`, '墨提斯之镜');
}


function makeReferenceBundleExportPayload(references) {
    return {
        format: STSC_REFERENCE_BUNDLE_EXPORT_FORMAT,
        formatVersion: STSC_REFERENCE_BUNDLE_EXPORT_VERSION,
        pluginVersion: STSC_VERSION,
        exportedAt: new Date().toISOString(),
        references: references.map(reference => makeReferenceExportPayload(reference).reference),
    };
}

function downloadReferenceBundleFile(references) {
    const selected = Array.isArray(references) ? references.filter(Boolean) : [];
    if (!selected.length) {
        toastr.warning('请至少选择一个要导出的资料库。', '墨提斯之镜');
        return false;
    }
    const payload = makeReferenceBundleExportPayload(selected);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    const date = new Date().toISOString().slice(0, 10);
    anchor.href = url;
    anchor.download = `墨提斯之镜-资料库合集-${date}.stsc-references.json`;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toastr.success(`已将 ${selected.length} 个资料库批量导出为一个合集文件。`, '墨提斯之镜');
    return true;
}

function openBatchReferenceExportDialog() {
    const references = getUiSettings().references;
    if (!references.length) {
        toastr.warning('当前没有可以导出的参考资料库。', '墨提斯之镜');
        return;
    }
    const items = references.map(reference => `
        <label class="stsc-batch-reference-item">
            <input type="checkbox" data-batch-reference-id="${escapeHtml(reference.id)}" checked>
            <span class="stsc-batch-reference-main"><b>${escapeHtml(reference.name)}</b><span>${escapeHtml(referenceTypeLabel(reference.type))}｜${reference.enabled ? '已启用' : '未启用'}｜${reference.scope === 'character' ? '角色专属' : '通用'}</span></span>
        </label>`).join('');
    openDialog(
        '批量导出资料库',
        `<div class="stsc-muted">勾选要一起分享的资料库。所有选中内容会被打包为一个文件，接收者导入一次即可全部加入。</div>
         <div class="stsc-batch-reference-tools">
            <button class="menu_button stsc-small-button" type="button" data-dialog-action="batch-reference-select-all">全选</button>
            <button class="menu_button stsc-small-button" type="button" data-dialog-action="batch-reference-select-none">清空</button>
            <span id="stsc_batch_reference_count" class="stsc-muted">已选择 ${references.length} 个</span>
         </div>
         <div class="stsc-batch-reference-list">${items}</div>`,
        '<button class="menu_button" type="button" data-dialog-action="cancel">取消</button>' +
        '<button class="menu_button stsc-primary-button" type="button" data-dialog-action="confirm-batch-reference-export">导出所选资料库</button>'
    );
}

function validateImportedReferenceRecord(reference) {
    if (!isPlainObject(reference)) throw new Error('资料库条目不是有效对象。');
    const name = typeof reference.name === 'string' ? reference.name.trim() : '';
    if (!name || name.length > 80) throw new Error('资料库名称为空或长度异常。');
    if (!Object.hasOwn(REFERENCE_TYPE_CONFIG, reference.type)) throw new Error(`资料库“${name}”的资料类型不正确。`);
    if (typeof reference.content !== 'string' || reference.content.length > 2_000_000) throw new Error(`资料库“${name}”的内容缺失或长度异常。`);
    if (typeof reference.enabled !== 'boolean') throw new Error(`资料库“${name}”的启用状态格式不正确。`);
    if (!['global', 'character'].includes(reference.scope)) throw new Error(`资料库“${name}”的生效范围不正确。`);
    if (!['before', 'prompt', 'chat'].includes(reference.position)) throw new Error(`资料库“${name}”的注入位置不正确。`);
    if (!Number.isInteger(reference.depth) || reference.depth < 0 || reference.depth > 20) throw new Error(`资料库“${name}”的注入深度不正确。`);
    if (!['system', 'user', 'assistant'].includes(reference.role)) throw new Error(`资料库“${name}”的注入角色不正确。`);
    if (typeof reference.addToCheck !== 'boolean') throw new Error(`资料库“${name}”的自动问题状态格式不正确。`);
    if (typeof reference.autoQuestion !== 'string' || reference.autoQuestion.length > 10000) throw new Error(`资料库“${name}”的自动问题格式不正确。`);
    return {
        name,
        type: reference.type,
        content: reference.content,
        scope: reference.scope,
        position: reference.position,
        depth: reference.depth,
        role: reference.role,
        addToCheck: reference.addToCheck,
        autoQuestion: reference.autoQuestion,
    };
}

function validateImportedReferencePayload(payload) {
    if (!isPlainObject(payload)) throw new Error('文件内容不是有效的资料库对象。');

    if (payload.format === STSC_REFERENCE_EXPORT_FORMAT) {
        if (payload.formatVersion !== STSC_REFERENCE_EXPORT_VERSION) throw new Error('该资料库文件版本暂不受支持。');
        if (!isPlainObject(payload.reference)) throw new Error('文件中缺少参考资料库内容。');
        return { isBundle: false, references: [validateImportedReferenceRecord(payload.reference)] };
    }

    if (payload.format === STSC_REFERENCE_BUNDLE_EXPORT_FORMAT) {
        if (payload.formatVersion !== STSC_REFERENCE_BUNDLE_EXPORT_VERSION) throw new Error('该资料库合集文件版本暂不受支持。');
        if (!Array.isArray(payload.references) || !payload.references.length) throw new Error('资料库合集为空。');
        if (payload.references.length > 500) throw new Error('资料库合集条目过多。');
        return { isBundle: true, references: payload.references.map(validateImportedReferenceRecord) };
    }

    throw new Error('文件不是由墨提斯之镜 插件导出的资料库或资料库合集。');
}

async function importReferenceFile(file) {
    if (!file) return;
    if (file.size > STSC_REFERENCE_IMPORT_MAX_BYTES) {
        toastr.error('格式不匹配：文件过大，无法作为参考资料库或资料库合集导入。', '墨提斯之镜');
        return;
    }

    try {
        const text = await file.text();
        let payload;
        try {
            payload = JSON.parse(text.replace(/^\uFEFF/, ''));
        } catch {
            throw new Error('文件不是有效的 JSON 资料库文件。');
        }

        const importedPayload = validateImportedReferencePayload(payload);
        const settings = getUiSettings();
        const created = [];
        const renamed = [];
        let containsCharacterScope = false;

        for (const imported of importedPayload.references) {
            const uniqueName = makeUniqueReferenceName(imported.name);
            const reference = createReference(uniqueName, imported.type);
            reference.content = imported.content;
            reference.scope = imported.scope;
            reference.position = imported.position;
            reference.depth = imported.depth;
            reference.role = imported.role;
            reference.autoQuestion = imported.autoQuestion || reference.autoQuestion;
            // 分享文件不得自动注入到接收者的角色扮演中；导入后必须由用户检查并手动启用。
            reference.enabled = false;
            reference.addToCheck = false;
            reference.characterKey = '';
            settings.references.push(reference);
            created.push(reference);
            if (!importedPayload.isBundle) expandedReferenceIds.add(reference.id);
            if (uniqueName !== imported.name) renamed.push(`${imported.name} → ${uniqueName}`);
            if (imported.scope === 'character') containsCharacterScope = true;
        }

        revealReferenceGroup(created[0]?.id, settings);
        markDirty();
        renderAll();

        const modeText = importedPayload.isBundle ? `已从资料库合集导入 ${created.length} 个资料库` : `已导入资料库“${created[0]?.name || ''}”`;
        const renameNote = renamed.length ? `；${renamed.length} 个重名条目已自动改名` : '';
        const bindingNote = containsCharacterScope ? '；角色专属绑定不会随文件导入，请手动绑定当前角色' : '';
        toastr.success(`${modeText}${renameNote}${bindingNote}。为了安全，所有导入资料库均保持关闭，请检查后手动启用并保存。`, '墨提斯之镜', { timeOut: 8000 });
    } catch (error) {
        console.warn('[STSC] 导入参考资料库失败：', error);
        toastr.error(`格式不匹配，文件错误或不是本插件导出的参考资料库。${error?.message ? ` ${error.message}` : ''}`, '墨提斯之镜', { timeOut: 7000 });
    }
}

function readCurrentPresetReferenceEntries(context) {
    const settings = context?.chatCompletionSettings;
    if ((context?.mainApi && context.mainApi !== 'openai') || !Array.isArray(settings?.prompts)) return null;
    // SillyTavern uses global prompt order (dummy character 100001) for Chat Completion.
    const order = Array.isArray(settings.prompt_order)
        ? settings.prompt_order.find(item => String(item?.character_id) === '100001')?.order : null;
    const orderById = new Map(Array.isArray(order) ? order.filter(item => item?.identifier).map((item, index) => [item.identifier, { index, enabled: item.enabled }]) : []);
    const entries = settings.prompts
        .filter(item => !item?.marker && typeof item?.content === 'string' && item.content.trim())
        .map((item, index) => ({
            name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : `预设条目 ${index + 1}`,
            content: item.content,
            disabled: item.enabled === false || (Array.isArray(order) && orderById.get(item.identifier)?.enabled !== true),
            order: orderById.get(item.identifier)?.index ?? Infinity,
        })).sort((a, b) => a.order - b.order);
    return { name: typeof settings.preset_settings_openai === 'string' ? settings.preset_settings_openai : '', entries };
}

function listReferenceSourceWorldBooks(context) {
    // Older SillyTavern builds expose the same names in the world editor selector.
    const names = typeof context?.getWorldInfoNames === 'function'
        ? context.getWorldInfoNames()
        : Array.from(document.getElementById('world_editor_select')?.options || [])
            .filter(option => option.value !== '').map(option => option.textContent);
    return [...new Set(Array.isArray(names) ? names.filter(name => typeof name === 'string' && name.trim()) : [])];
}

function readWorldReferenceEntries(book) {
    if (!book?.entries || typeof book.entries !== 'object') return [];
    return Object.values(book.entries)
        .filter(item => typeof item?.content === 'string' && item.content.trim())
        .map((item, index) => ({
            name: (typeof item.comment === 'string' && item.comment.trim())
                || (Array.isArray(item.key) && item.key.filter(key => typeof key === 'string' && key.trim()).join('、'))
                || `世界书条目 ${index + 1}`,
            content: item.content,
            disabled: item.disable === true,
            order: Number.isFinite(item.displayIndex) ? item.displayIndex : Infinity,
        })).sort((a, b) => a.order - b.order);
}

function renderReferenceSourceDialog(state) {
    const items = state.entries.map((entry, index) => {
        const preview = entry.content.trim();
        return `<label class="stsc-batch-reference-item" data-reference-source-row="${index}">
            <input type="checkbox" data-reference-source-entry="${index}" ${state.selected.has(index) ? 'checked' : ''}>
            <span class="stsc-batch-reference-main"><b>${escapeHtml(entry.name)}</b>
                ${entry.disabled ? '<span>原条目已关闭或未启用</span>' : ''}
                <span class="stsc-reference-source-preview">${escapeHtml(preview.slice(0, 300))}${preview.length > 300 ? '…' : ''}</span>
            </span></label>`;
    }).join('');
    openDialog('从预设／世界书导入',
        `<div class="stsc-field"><label for="stsc_reference_source_kind">导入来源</label>
            <select id="stsc_reference_source_kind" class="text_pole">
                <option value="preset" ${state.source === 'preset' ? 'selected' : ''}>当前酒馆预设</option>
                <option value="world" ${state.source === 'world' ? 'selected' : ''}>世界书</option>
            </select></div>
        ${state.source === 'world' ? `<div class="stsc-field"><label for="stsc_reference_source_book">选择世界书</label>
            <select id="stsc_reference_source_book" class="text_pole">
                <option value="">请选择一本世界书</option>
                ${state.books.map((name, index) => `<option value="${index}" ${state.bookIndex === index ? 'selected' : ''}>${escapeHtml(name)}</option>`).join('')}
            </select></div>` : `<div class="stsc-muted">当前预设：${escapeHtml(state.name || '未命名／不可用')}</div>`}
        <div class="stsc-muted">只复制名称和正文，导入为独立资料，归入默认分组并保持关闭。不修改原预设或世界书，不继承触发规则，也不生成自检问题。</div>
        ${items ? `<div class="stsc-batch-reference-tools">
            <input id="stsc_reference_source_search" class="text_pole" type="search" placeholder="搜索条目名称或正文" aria-label="搜索条目名称或正文">
            <span id="stsc_reference_source_count" class="stsc-muted" aria-live="polite">已选择 ${state.selected.size} 条</span>
            </div><div id="stsc_reference_source_items" class="stsc-batch-reference-list">${items}</div>`
            : `<div class="stsc-empty" role="status">${escapeHtml(state.message)}</div>`}
        ${state.failed ? '<button class="menu_button" type="button" data-dialog-action="retry-reference-source-book">重试读取</button>' : ''}`,
        '<button class="menu_button" type="button" data-dialog-action="cancel">取消</button>'
        + `<button class="menu_button stsc-primary-button" type="button" data-dialog-action="confirm-reference-source" ${state.selected.size ? '' : 'disabled'}>确认导入</button>`);
    referenceSourceDialogState = state;
    $('#stsc_dialog_body').scrollTop(0);
}

function openReferenceSourceDialog(source = 'preset') {
    const state = { source, books: [], bookIndex: -1, name: '', entries: [], selected: new Set(), message: '' };
    try {
        const context = ctx();
        if (source === 'world') {
            state.books = listReferenceSourceWorldBooks(context);
            state.message = state.books.length ? '请先选择一本世界书。切换世界书会清空当前勾选。' : '没有可读取的世界书。';
        } else {
            const preset = readCurrentPresetReferenceEntries(context);
            if (preset) Object.assign(state, preset);
            state.message = preset ? '当前预设没有可复制的正文条目。' : '未能读取当前聊天补全预设，仍可切换至世界书导入。';
        }
    } catch {
        state.message = '读取来源失败，请关闭窗口后重试。';
    }
    renderReferenceSourceDialog(state);
}

async function selectReferenceSourceBook(value) {
    const state = referenceSourceDialogState;
    if (state?.source !== 'world') return;
    const index = value === '' ? -1 : Number(value);
    const name = Number.isInteger(index) && index >= 0 ? state.books[index] : null;
    const request = {};
    Object.assign(state, { request, bookIndex: name ? index : -1, entries: [], selected: new Set(), failed: false,
        message: name ? '正在读取世界书条目…' : '请先选择一本世界书。' });
    renderReferenceSourceDialog(state);
    if (!name) return;
    try {
        const book = await ctx()?.loadWorldInfo?.(name);
        if (!book) throw new Error('World book unavailable');
        if (referenceSourceDialogState !== state || state.request !== request) return;
        state.entries = readWorldReferenceEntries(book);
        state.message = '这本世界书没有可复制的正文条目。';
    } catch {
        if (referenceSourceDialogState !== state || state.request !== request) return;
        state.failed = true;
        state.message = '读取世界书失败，请重试或选择其他世界书。';
    }
    renderReferenceSourceDialog(state);
}

function confirmReferenceSourceImport() {
    const state = referenceSourceDialogState;
    if (!state?.selected.size || !editDraft) return;
    const entries = state.entries.filter((_, index) => state.selected.has(index));
    for (const entry of entries) {
        editDraft.references.push({ ...createReference(makeUniqueReferenceName(entry.name)), content: entry.content, enabled: false });
    }
    if (!entries.length) return;
    revealReferenceGroup('', editDraft);
    markDirty();
    closeDialog();
    renderReferencesTab();
    toastr.success(`已导入 ${entries.length} 条资料。请点击顶部“保存更改”。`, '墨提斯之镜');
}

function openCreatePresetDialog(kind) {
    const label = kind === 'character' ? '角色预设' : '通用预设';
    openDialog(
        `新建${label}`,
        `<div class="stsc-field">
            <label>预设名称</label>
            <input id="stsc_new_preset_name" class="text_pole" type="text" maxlength="80" placeholder="请输入不重复的预设名称">
            <div id="stsc_new_preset_error" class="stsc-dialog-error"></div>
        </div>
        <div class="stsc-muted" style="margin-top:9px">${kind === 'character' ? '创建后默认不绑定角色，需要在角色卡聊天页面中手动绑定。' : '创建后不会自动替换当前通用预设，确认内容后可以手动设为当前通用。'}</div>`,
        `<button class="menu_button" type="button" data-dialog-action="cancel">取消</button>
         <button class="menu_button" type="button" data-dialog-action="create-preset" data-kind="${kind}">确认创建</button>`
    );
    setTimeout(() => $('#stsc_new_preset_name').trigger('focus'), 0);
}

function openCreateReferenceDialog() {
    openDialog(
        '新建参考资料库',
        `<div class="stsc-field">
            <label>资料库名称</label>
            <input id="stsc_new_reference_name" class="text_pole" type="text" maxlength="80" placeholder="请输入不重复的资料库名称">
        </div>
        <div class="stsc-field" style="margin-top:10px">
            <label for="stsc_new_reference_group">所属分组</label>
            <select id="stsc_new_reference_group" class="text_pole">${referenceGroupOptions(referenceGroupFilter || '', getUiSettings())}</select>
        </div>
        <div class="stsc-field" style="margin-top:10px">
            <label>资料类型</label>
            <select id="stsc_new_reference_type" class="text_pole">
                <option value="style">文风</option>
                <option value="restriction">限制</option>
                <option value="other">其他</option>
            </select>
        </div>
        <div class="stsc-reference-type-help">
            <div><strong>文风：</strong>自动放在主提示词内，并生成“是否遵照该文风、如何体现”的自检问题。</div>
            <div><strong>限制：</strong>自动以 System 身份插入聊天深度 0，靠近本轮生成位置，并生成强制限制检查问题。</div>
            <div><strong>其他：</strong>使用通用推荐位置与通用检查问题，之后仍可手动调整。</div>
        </div>
        <div id="stsc_new_reference_error" class="stsc-dialog-error"></div>`,
        `<button class="menu_button" type="button" data-dialog-action="cancel">取消</button>
         <button class="menu_button stsc-primary-button" type="button" data-dialog-action="create-reference">确认创建</button>`
    );
    setTimeout(() => $('#stsc_new_reference_name').trigger('focus'), 0);
}

function looksLikeQuestion(text) {
    const value = String(text || '').trim();
    if (!value) return false;
    if (/[？?]\s*$/.test(value)) return true;
    return /^(是否|有无|能否|可否|当前|本轮|此时|角色|两人|他们|应该|应当|如何|为何|为什么|什么|哪|哪些|怎样|怎么|请(?:说明|判断|分析|确认|回答|概括|检查)|根据.+(?:如何|是否|应该))/u.test(value);
}

function splitBulkQuestions(raw) {
    const text = String(raw || '').replace(/\r\n?/g, '\n').trim();
    if (!text) return [];

    const output = text
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
        .map(line => line.replace(/^\s*(?:[-*•·]+|(?:\d+|[一二三四五六七八九十百]+)[\.、：:)）-])\s*/u, '').trim())
        .filter(Boolean);

    return [...new Set(output)];
}

function renderBulkImportDialog() {
    if (!bulkDraft) return;
    const itemsHtml = bulkDraft.items.length ? bulkDraft.items.map((item, index) => `
        <div class="stsc-bulk-item" data-bulk-index="${index}">
            <div class="stsc-card-header">
                <div class="stsc-card-title">识别结果 ${index + 1}</div>
                <button class="menu_button stsc-small-button stsc-danger-button" type="button" data-dialog-action="delete-bulk-item">删除</button>
            </div>
            <textarea class="text_pole stsc-textarea" data-bulk-field="text">${escapeHtml(item)}</textarea>
        </div>`).join('') : '<div class="stsc-empty">还没有识别结果。粘贴内容后点击“开始识别”。</div>';

    openDialog(
        '批量导入问题',
        `<div class="stsc-field">
            <label>粘贴原始内容</label>
            <textarea id="stsc_bulk_raw" class="text_pole stsc-bulk-raw" placeholder="每行填写一道问题。即使同一行有多个问号，也只会识别为一道问题。">${escapeHtml(bulkDraft.raw)}</textarea>
        </div>
        <div class="stsc-toolbar" style="margin-top:9px">
            <button class="menu_button" type="button" data-dialog-action="recognize-bulk">开始识别 / 重新识别</button>
            <button class="menu_button" type="button" data-dialog-action="add-bulk-item">＋ 手动补一条</button>
        </div>
        <div class="stsc-muted" style="margin-top:9px">仅按换行识别：每个非空行视为一道完整问题，不会按问号拆分。识别结果只是临时草稿，可先修改或删除，确认后才会加入当前预设。</div>
        <div class="stsc-bulk-preview">${itemsHtml}</div>`,
        `<button class="menu_button" type="button" data-dialog-action="cancel">取消</button>
         <button class="menu_button" type="button" data-dialog-action="confirm-bulk" ${bulkDraft.items.length ? '' : 'disabled'}>确认导入（${bulkDraft.items.length}）</button>`
    );
}

function openBulkImportDialog(preset) {
    if (!preset) return;
    bulkDraft = { presetId: preset.id, raw: '', items: [] };
    renderBulkImportDialog();
}

async function testCurrentPreset() {
    if (testBusy) return;
    const context = ctx();
    const settings = getUiSettings();
    const questions = getActiveQuestions(settings);
    const references = getActiveReferences(settings);
    if (!questions.length) {
        toastr.warning('当前没有生效的问题可以测试。', '墨提斯之镜');
        return;
    }

    testBusy = true;
    const loader = context.loader?.show?.({
        message: '正在测试自检预设…',
        title: '墨提斯之镜',
        toastMode: 'stoppable',
    });

    try {
        clearRuntimePrompts();
        applyReferencePrompts(references);
        const questionText = questions.map((q, i) => `${i + 1}. [${q.type === 'boolean' ? '判断题' : '开放问答'}｜${q.length}｜${q.requireEvidence ? '需要依据' : '无需强制依据'}] ${q.text}`).join('\n');
        const prompt = `
这是墨提斯之镜 插件的“测试预设”功能。请读取当前角色设定、聊天上文、已注入的参考资料以及下面全部问题。

任务：
1. 逐题正常回答，但绝对不要输出角色扮演正文、对白、动作或状态栏。
2. 回答完成后输出【测试结论】，判断：问题能否正常理解；哪些问题语义相似；哪些可能冲突；哪些太模糊；问题类型或回答长度是否不合适。
3. 不要为了给建议而虚构问题。没有明显问题时，明确写“整体可正常使用”。

本次实际生效问题共 ${questions.length} 题：
${questionText}
`.trim();
        internalQuietActive = true;
        const result = await context.generateQuietPrompt({ quietPrompt: prompt });
        internalQuietActive = false;
        lastTestResult = String(result || '').trim() || '测试没有返回内容。';
        toastr.success('测试完成，没有生成正文。', '墨提斯之镜');
        switchTab('presets');
        renderAll();
    } catch (error) {
        internalQuietActive = false;
        console.error('[STSC] 测试预设失败：', error);
        toastr.error('测试调用失败，请检查当前API连接。', '墨提斯之镜');
    } finally {
        clearRuntimePrompts();
        testBusy = false;
        await loader?.hide?.();
    }
}

function bindUiEvents() {
    $('#stsc_floating_panel').on('click', '[data-floating-expand]', function () {
        const cards = document.querySelectorAll('#stsc_floating_content .stsc-floating-answer');
        const open = Array.from(cards).some(card => !card.open);
        cards.forEach(card => { card.open = open; });
        this.textContent = open ? '收起全部' : '展开全部';
    });
    // Escape dismisses only this topmost help, not the manager beneath it.
    document.getElementById('stsc_help_dialog')?.addEventListener('keydown', event => {
        if (event.key === 'Escape') event.stopPropagation();
    });
    // An independent native modal keeps help from replacing an in-progress operation dialog.
    $('#stsc_manager_overlay, #stsc_dialog_overlay, #stsc_floating_panel').on('click', '[data-ui-help]', function (event) {
        event.preventDefault();
        event.stopPropagation();
        openUiHelp(this);
    });
    $('#stsc_help_close').on('click', () => document.getElementById('stsc_help_dialog')?.close());
    $('#stsc_help_dialog').on('click', function (event) {
        if (event.target !== this) return;
        const box = this.getBoundingClientRect();
        if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) this.close();
    });
    $('#stsc_dialog_overlay').on('input', '#stsc_error_help_search', function () {
        if (!errorHelpState) return;
        errorHelpState.query = this.value;
        errorHelpState.targetIds = [];
        renderErrorHelpResults();
    });
    $('#stsc_dialog_overlay').on('change', '#stsc_reference_plan_select', function () {
        renderReferencePlansDialog(this.value);
    });
    $('#stsc_dialog_overlay').on('change', '[data-plan-field]', function () {
        const plan = getReferencePlan(referencePlanDialogState?.id);
        const id = $(this).closest('[data-plan-reference-id]').data('plan-reference-id');
        const entry = plan?.entries.find(item => item.referenceId === id);
        const field = $(this).data('plan-field');
        if (!entry || !['enabled', 'addToCheck'].includes(field) || (field === 'addToCheck' && !entry.enabled)) return;
        entry[field] = this.checked;
        markDirty();
        renderReferencePlansDialog(plan.id);
    });
    $('#stsc_dialog_overlay').on('click', '[data-plan-action]', function () {
        try {
            handleReferencePlanAction($(this).data('plan-action'), $(this).closest('[data-plan-reference-id]').data('plan-reference-id'));
        } catch (error) {
            toastr.warning(error.message, '墨提斯之镜');
        }
    });
    $('#stsc_manager_overlay, #stsc_dialog_overlay').on('click', '[data-reference-group-action]', function () {
        handleReferenceGroupAction($(this).data('reference-group-action'), String($(this).data('group-id') ?? ''));
    });
    $('#stsc_manager_overlay').on('change', '#stsc_reference_group_filter', function () {
        referenceGroupFilter = this.value === '*' ? null : this.value;
        renderReferencesTab();
    });
    $('#stsc_manager_overlay').on('change', '#stsc_update_notices_enabled', function () {
        getUiSettings().updateNotice.enabled = this.checked;
        markDirty();
    });
    $('#stsc_close_manager').on('click', closeManager);
    $('#stsc_version_button').on('click', openVersionDialog);
    $('#stsc_log_button').on('click', openLogDialog);
    $('#stsc_save_changes').on('click', () => commitEditDraft());
    $('#stsc_floating_button').on('click', function (event) {
        event.preventDefault();
        if (Date.now() < suppressFloatingClickUntil) return;
        toggleFloatingPanel();
    });
    $('#stsc_floating_button').on('pointerdown', beginFloatingDrag);
    $(document).on('pointermove.stscFloating', moveFloatingDrag);
    $(document).on('pointerup.stscFloating pointercancel.stscFloating', endFloatingDrag);
    const closeFloating = (event) => {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        event?.stopImmediatePropagation?.();
        toggleFloatingPanel(false);
    };
    const floatingCloseButton = document.getElementById('stsc_floating_close');
    floatingCloseButton?.addEventListener('pointerup', closeFloating, { passive: false });
    floatingCloseButton?.addEventListener('touchend', closeFloating, { passive: false });
    floatingCloseButton?.addEventListener('click', closeFloating, { passive: false });
    $('#stsc_floating_open_manager').on('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        toggleFloatingPanel(false);
        openManager(floatingPanelPage === 'instructions' ? 'temporary' : floatingPanelPage === 'review' ? 'settings' : 'status');
    });
    $('#stsc_floating_panel').on('click', '[data-floating-page]', function (event) {
        event.preventDefault();
        const requestedPage = String($(this).data('floating-page') || 'check');
        const nextPage = ['check', 'instructions', 'review'].includes(requestedPage) ? requestedPage : 'check';
        if (floatingPanelPage === nextPage) return;
        floatingPanelPage = nextPage;
        renderFloating();
        if (floatingPanelPage === 'check' && !$('#stsc_floating_panel').hasClass('stsc-hidden')) void markLatestIssueViewed();
    });
    $('#stsc_floating_panel').on('change', '[data-floating-instruction-mode]', function () {
        const id = $(this).closest('[data-floating-temp-id]').data('floating-temp-id');
        const previous = instructionActivationMode(id, normalizeSettings());
        if (!setInstructionActivation(id, this.value)) this.value = previous;
    });
    $('#stsc_dialog_close').on('click', closeDialog);

    // 不再点击黑色背景关闭，避免用户拖选/复制文字时误退出插件。
    $(document).on('keydown.stsc', function (event) {
        if (event.key !== 'Escape') return;
        if (!$('#stsc_dialog_overlay').hasClass('stsc-hidden')) closeDialog();
        else if (!$('#stsc_manager_overlay').hasClass('stsc-hidden')) closeManager();
        else if (!$('#stsc_floating_panel').hasClass('stsc-hidden')) toggleFloatingPanel(false);
    });

    $('#stsc_manager_overlay').on('click', '.stsc-tab', function () {
        switchTab($(this).data('tab'));
    });

    $('#stsc_manager_overlay').on('click', '[data-preset-section]', function () {
        const next = $(this).data('preset-section') === 'character' ? 'character' : 'general';
        if (next === getUiSettings().ui.presetSection) return;
        requestUnsavedDecision(() => {
            getUiSettings().ui.presetSection = next;
            renderPresetsTab();
            updateSaveState();
        });
    });

    $('#stsc_manager_overlay').on('change', '#stsc_general_preset_select', function () {
        const next = this.value;
        requestUnsavedDecision(() => {
            getUiSettings().ui.editingGeneralPresetId = next;
            renderPresetsTab();
            updateSaveState();
        });
    });

    $('#stsc_manager_overlay').on('change', '#stsc_character_preset_select', function () {
        const next = this.value;
        requestUnsavedDecision(() => {
            getUiSettings().ui.editingCharacterPresetId = next;
            renderPresetsTab();
            updateSaveState();
        });
    });

    $('#stsc_manager_overlay').on('change', '#stsc_preset_name', function () {
        const preset = getEditingPreset();
        if (!preset) return;
        const nextName = String(this.value || '').trim();
        if (!nextName) {
            toastr.warning('预设名称不能为空。', '墨提斯之镜');
            renderPresetsTab();
            return;
        }
        if (presetNameExists(nextName, preset.id)) {
            toastr.warning('已经存在同名预设，请换一个名称。', '墨提斯之镜');
            renderPresetsTab();
            return;
        }
        preset.name = nextName;
        markDirty();
        // A blur must not replace the button the user is clicking next (including help).
        $('#stsc_tab_presets .stsc-preset-select').find('option').each(function () {
            // A new option also invalidates Select2's cached search text for this entry.
            if (this.value === preset.id) $(this).replaceWith(new Option(nextName, this.value, this.defaultSelected, this.selected));
        });
        $('#stsc_tab_presets .stsc-preset-select').trigger('change.select2');
        renderManagerSubtitle();
        renderStatusTab();
        renderFloating();
    });

    $('#stsc_manager_overlay').on('change', '#stsc_preset_enabled', function () {
        const preset = getEditingPreset();
        if (!preset) return;
        preset.enabled = this.checked;
        markDirty();
        renderAll();
    });

    $('#stsc_manager_overlay').on('input change', '[data-question-field]', function () {
        const preset = getEditingPreset();
        const card = $(this).closest('[data-question-id]');
        const question = preset?.questions.find(x => x.id === card.data('question-id'));
        if (!question) return;
        const field = $(this).data('question-field');
        question[field] = this.type === 'checkbox' ? this.checked : this.value;
        if (field === 'enabled') card.find('.stsc-summary-enable span').text(question.enabled ? '已启用' : '未启用');
        if (field === 'text') card.find('.stsc-question-summary-text span').text(String(question.text || '').trim() || '未填写问题内容');
        markDirty();
        renderCompact();
        renderManagerSubtitle();
    });

    $('#stsc_manager_overlay').on('input change', '[data-reference-field]', function (event) {
        const $card = $(this).closest('[data-reference-id]');
        const id = $card.data('reference-id');
        const reference = getUiSettings().references.find(x => x.id === id);
        if (!reference) return;
        const field = $(this).data('reference-field');

        if (field === 'groupId') {
            if (event.type !== 'change') return;
            try {
                if (moveReferencesToGroup([id], this.value)) {
                    markDirty();
                    renderReferencesTab();
                }
            } catch (error) { toastr.warning(error.message, '墨提斯之镜'); }
            return;
        }

        if (field === 'name') {
            const nextName = String(this.value || '').trim();
            const $error = $card.find('[data-reference-name-error]');
            if (!nextName) {
                $error.text('资料库名称不能为空。');
                if (event.type === 'change') {
                    this.value = reference.name;
                    $error.empty();
                    toastr.warning('资料库名称不能为空。', '墨提斯之镜');
                }
                return;
            }
            if (referenceNameExists(nextName, reference.id)) {
                $error.text('已经存在同名资料库，请换一个名称。');
                if (event.type === 'change') {
                    this.value = reference.name;
                    $error.empty();
                    toastr.warning('已经存在同名资料库，请换一个名称。', '墨提斯之镜');
                }
                return;
            }
            $error.empty();
            reference.name = nextName;
            $card.find('.stsc-reference-summary-name').text(nextName);
            markDirty();
            renderCompact();
            renderManagerSubtitle();
            return;
        }

        if (field === 'enabled') {
            reference.enabled = this.checked;
            markDirty();
            renderReferencesTab();
            renderCompact();
            renderManagerSubtitle();
            return;
        }

        if (field === 'type') {
            applyReferenceTypeDefaults(reference, this.value);
            markDirty();
            renderReferencesTab();
            renderCompact();
            renderManagerSubtitle();
            toastr.info(`已切换为“${referenceTypeLabel(reference.type)}”，并应用推荐注入位置。`, '墨提斯之镜');
            return;
        }

        if (field === 'addToCheck') {
            if (!reference.enabled) {
                reference.addToCheck = false;
                this.checked = false;
                toastr.warning('请先启用这个资料库，才能启用对应的自检问题。', '墨提斯之镜');
                return;
            }
            reference.addToCheck = this.checked;
        } else {
            reference[field] = this.type === 'checkbox' ? this.checked : this.value;
        }

        if (field === 'depth') reference.depth = clampNumber(reference.depth, 0, 20, 0);
        markDirty();
        renderCompact();
        renderManagerSubtitle();
    });

    $('#stsc_manager_overlay').on('click', '[data-manager-instruction-switch]', function () {
        const $card = $(this).closest('[data-temp-id]');
        const mode = instructionActivationMode($card.data('temp-id'));
        $card.find('[data-manager-instruction-mode]').val(mode === 'off' ? 'always' : 'off').trigger('change');
    });

    $('#stsc_manager_overlay').on('change', '[data-manager-instruction-mode]', function () {
        const $card = $(this).closest('[data-temp-id]');
        const id = $card.data('temp-id');
        setDraftInstructionActivation(id, this.value);
        // Reflect the actual draft, including rejected attempts to enable empty instructions.
        const mode = instructionActivationMode(id);
        this.value = mode;
        $(this).removeClass('stsc-instruction-mode-off stsc-instruction-mode-once stsc-instruction-mode-always')
            .addClass(`stsc-instruction-mode-${mode}`);
        $card.find('[data-manager-instruction-switch]').attr({
            'aria-checked': String(mode !== 'off'),
            'data-activation': mode,
            title: `${instructionActivationLabel(mode)}（保存后生效）`,
        });
    });

    $('#stsc_manager_overlay').on('input change', '[data-temp-field]', function () {
        const $card = $(this).closest('[data-temp-id]');
        const id = $card.data('temp-id');
        const instruction = getUiSettings().temporaryInstructions.find(x => x.id === id);
        if (!instruction) return;
        const field = $(this).data('temp-field');
        instruction[field] = this.value;
        if (field === 'name') $card.find('.stsc-temp-summary-text b').text(instruction.name || '未命名快捷指令');
        if (field === 'content') $card.find('.stsc-temp-summary-text span').text(String(instruction.content || '').trim() || '尚未填写指令内容');
        markDirty();
    });

    $('#stsc_manager_overlay').on('change', '#stsc_setting_enabled', function () {
        getUiSettings().enabled = this.checked;
        markDirty();
        renderAll();
    });
    $('#stsc_manager_overlay').on('change', '#stsc_setting_mode', function () {
        getUiSettings().mode = ['single', 'dual_api'].includes(this.value) ? this.value : 'single';
        markDirty();
        renderAll();
    });
    $('#stsc_manager_overlay').on('change', '#stsc_dual_provider', function () {
        const settings = getUiSettings();
        if (providerId(this.value) === providerId(settings.dualApi.provider)) return;
        rememberActiveApiProfile(settings);
        settings.activeApiProfileId = '';
        settings.dualApi = switchProvider(settings.dualApi, this.value);
        markDirty();
        resetDualApiModelState();
        renderSettingsTab();
        updateSaveState();
    });
    $('#stsc_manager_overlay').on('change', '#stsc_api_profile_select', function () {
        if (!switchApiProfile(this.value)) {
            $(this).val(getUiSettings().activeApiProfileId);
            return;
        }
        markDirty();
        resetDualApiModelState();
        renderSettingsTab();
    });
    $('#stsc_manager_overlay').on('input change', '#stsc_dual_model_manual', function () {
        getUiSettings().dualApi.model = this.value.trim();
        markDirty();
        invalidateApiConnectionTest();
        updateDualApiModelControl();
    });
    $('#stsc_manager_overlay').on('click', '#stsc_test_api_connection', testDualApiConnection);
    $('#stsc_manager_overlay').on('input change', '#stsc_dual_endpoint', function (event) {
        const dual = getUiSettings().dualApi;
        dual.endpoint = this.value;
        if (event.type === 'change') {
            const normalized = normalizeDualApiBaseUrl(this.value);
            if (normalized) {
                dual.endpoint = normalized;
                this.value = normalized;
            }
        }
        markDirty();
        resetDualApiModelState();
    });
    $('#stsc_manager_overlay').on('change', '#stsc_dual_model', function () {
        if (!dualApiModels.includes(this.value)) return;
        getUiSettings().dualApi.model = this.value;
        $('#stsc_dual_model_manual').val(this.value);
        invalidateApiConnectionTest();
        markDirty();
    });
    $('#stsc_manager_overlay').on('input change', '#stsc_dual_api_key', function () {
        getUiSettings().dualApi.apiKey = this.value;
        markDirty();
        resetDualApiModelState();
    });
    $('#stsc_manager_overlay').on('click', '#stsc_refresh_models', function () {
        scheduleDualApiModelFetch(0, { force: true, showToast: true });
    });
    $('#stsc_manager_overlay').on('click', '#stsc_toggle_api_key', function () {
        const input = document.getElementById('stsc_dual_api_key');
        if (!input) return;
        const showing = input.type === 'text';
        input.type = showing ? 'password' : 'text';
        $(this).text(showing ? '显示' : '隐藏');
    });
    $('#stsc_manager_overlay').on('change', '#stsc_dual_max_tokens', function () {
        getUiSettings().dualApi.maxTokens = normalizeMaxTokens(this.value);
        this.value = Math.round(getUiSettings().dualApi.maxTokens);
        markDirty();
        invalidateApiConnectionTest();
    });
    for (const [selector, field] of [['#stsc_dual_temperature', 'temperature'], ['#stsc_dual_top_p', 'topP'], ['#stsc_dual_reasoning_effort', 'reasoningEffort']]) {
        $('#stsc_manager_overlay').on('change', selector, function () {
            const dual = getUiSettings().dualApi;
            const value = this.value.trim();
            try {
                requestParameters({ ...dual, [field]: value });
            } catch (error) {
                this.value = dual[field] ?? '';
                toastr.error(error.message, '墨提斯之镜');
                return;
            }
            dual[field] = value;
            markDirty();
            invalidateApiConnectionTest();
        });
    }
    $('#stsc_manager_overlay').on('input change', '#stsc_dual_preamble', function () {
        getUiSettings().dualApi.preamble = this.value;
        markDirty();
    });
    $('#stsc_manager_overlay').on('click', '#stsc_dual_reset_parameters', function () {
        Object.assign(getUiSettings().dualApi, { maxTokens: DEFAULT_MAX_TOKENS, temperature: '', topP: '', reasoningEffort: '' });
        markDirty();
        invalidateApiConnectionTest();
        renderSettingsTab();
    });
    $('#stsc_manager_overlay').on('change', '#stsc_dual_timeout_seconds', function () {
        getUiSettings().dualApi.timeoutSeconds = normalizeDualApiTimeout(this.value);
        this.value = Math.round(getUiSettings().dualApi.timeoutSeconds);
        markDirty();
    });
    $('#stsc_manager_overlay').on('change', '#stsc_dual_stream', function () {
        getUiSettings().dualApi.stream = this.checked;
        markDirty();
        renderSettingsTab();
    });
    $('#stsc_manager_overlay').on('change', '#stsc_dual_retry_transient', function () {
        getUiSettings().dualApi.retryTransient = this.checked;
        markDirty();
    });
    $('#stsc_manager_overlay').on('change', '#stsc_dual_context_mode', function () {
        getUiSettings().dualApi.contextMode = ['recent5', 'custom', 'all'].includes(this.value) ? this.value : 'recent5';
        markDirty();
        renderSettingsTab();
        updateSaveState();
    });
    $('#stsc_manager_overlay').on('change', '#stsc_dual_custom_turns', function () {
        getUiSettings().dualApi.customTurns = clampNumber(this.value, 1, 100, 5);
        this.value = Math.round(getUiSettings().dualApi.customTurns);
        markDirty();
    });
    $('#stsc_manager_overlay').on('change', '#stsc_dual_transform_format', function () {
        getUiSettings().dualApi.transformFormat = this.checked;
        markDirty();
        renderSettingsTab();
        updateSaveState();
    });
    $('#stsc_floating_panel').on('change', '[data-review-issue-id]', async function () {
        const latest = getLatestResult();
        const issue = latest?.previousReview?.issues?.find(item => item.id === String($(this).data('review-issue-id') || ''));
        if (!issue) return;
        issue.selected = this.checked;
        await saveLatestResult(latest);
        renderFloatingReviewPage();
    });
    $('#stsc_manager_overlay').on('change', '#stsc_previous_review', function () {
        getUiSettings().dualApi.previousReview = this.checked;
        markDirty();
        renderSettingsTab();
        updateSaveState();
    });
    $('#stsc_manager_overlay').on('change', '#stsc_review_content_only', function () {
        getUiSettings().dualApi.reviewContentOnly = this.checked;
        markDirty();
    });
    $('#stsc_manager_overlay').on('change', '#stsc_dual_failure_mode', function () {
        getUiSettings().dualApi.failureMode = ['fallback_single', 'stop'].includes(this.value) ? this.value : 'fallback_single';
        markDirty();
    });
    $('#stsc_manager_overlay').on('change', '#stsc_general_enabled', function () {
        getUiSettings().generalEnabled = this.checked;
        markDirty();
        renderAll();
    });
    $('#stsc_manager_overlay').on('change', '#stsc_character_enabled', function () {
        getUiSettings().characterEnabled = this.checked;
        markDirty();
        renderAll();
    });
    $('#stsc_manager_overlay').on('change', '#stsc_injection_position', function () {
        getUiSettings().injection.position = this.value;
        markDirty();
        renderAll();
    });
    $('#stsc_manager_overlay').on('change', '#stsc_injection_depth', function () {
        getUiSettings().injection.depth = clampNumber(this.value, 0, 20, 0);
        markDirty();
    });
    $('#stsc_manager_overlay').on('change', '#stsc_injection_role', function () {
        getUiSettings().injection.role = this.value;
        markDirty();
    });

    $('#stsc_manager_overlay').on('change', 'input[name="stsc_theme"]', function () {
        if (!STSC_THEMES.some(theme => theme.id === this.value)) return;
        getUiSettings().appearance.theme = this.value;
        markDirty();
        renderFloating();
    });
    $('#stsc_manager_overlay').on('change', 'input[name="stsc_mode"]', function () {
        getUiSettings().appearance.themeMode = this.value === 'night' ? 'night' : 'day';
        markDirty();
        renderFloating();
    });
    $('#stsc_manager_overlay').on('change', '#stsc_floating_enabled', function () {
        getUiSettings().appearance.floatingEnabled = this.checked;
        markDirty();
        renderFloating();
    });

    $('#stsc_manager_overlay').on('change', '#stsc_floating_style', function () {
        getUiSettings().appearance.floatingStyle = this.value;
        markDirty();
        applyFloatingAppearance(getUiSettings());
        layoutFloatingPanel();
    });
    $('#stsc_manager_overlay').on('input change', '#stsc_floating_opacity', function () {
        getUiSettings().appearance.floatingOpacity = clampNumber(Number(this.value) / 100, 0.1, 1, DEFAULT_SETTINGS.appearance.floatingOpacity);
        $('#stsc_floating_opacity_value').text(`${Math.round(getUiSettings().appearance.floatingOpacity * 100)}%`);
        markDirty();
        applyFloatingAppearance(getUiSettings());
    });
    $('#stsc_manager_overlay').on('input change', '#stsc_floating_button_size', function () {
        getUiSettings().appearance.floatingButtonSize = clampNumber(this.value, 34, 50, 50);
        $('#stsc_floating_button_size_value').text(`${Math.round(getUiSettings().appearance.floatingButtonSize)}px`);
        markDirty();
        applyFloatingAppearance(getUiSettings());
        applyFloatingPosition(getUiSettings());
        if (!$('#stsc_floating_panel').hasClass('stsc-hidden')) layoutFloatingPanel();
    });
    $('#stsc_manager_overlay').on('input change', '#stsc_floating_width', function () {
        getUiSettings().appearance.floatingWidth = clampNumber(this.value, 300, 680, DEFAULT_SETTINGS.appearance.floatingWidth);
        $('#stsc_floating_width_value').text(`${Math.round(getUiSettings().appearance.floatingWidth)}px`);
        markDirty();
        applyFloatingAppearance(getUiSettings());
        layoutFloatingPanel();
    });
    $('#stsc_manager_overlay').on('input change', '#stsc_floating_height', function () {
        getUiSettings().appearance.floatingHeight = clampNumber(this.value, 300, 820, DEFAULT_SETTINGS.appearance.floatingHeight);
        $('#stsc_floating_height_value').text(`${Math.round(getUiSettings().appearance.floatingHeight)}px`);
        markDirty();
        applyFloatingAppearance(getUiSettings());
        layoutFloatingPanel();
    });

    $('#stsc_manager_overlay').on('click', '[data-action]', async function () {
        const action = $(this).data('action');
        const settings = getUiSettings();
        const preset = getEditingPreset(null, settings);

        if (action === 'create-api-profile' || action === 'rename-api-profile') {
            const name = document.getElementById('stsc_api_profile_name')?.value || '';
            try {
                if (action === 'create-api-profile') createApiProfile(name, settings);
                else if (!renameApiProfile(name, settings)) return;
                markDirty();
                renderSettingsTab();
                toastr.success('API配置已记入草稿，请点击顶部“保存更改”。', '墨提斯之镜');
            } catch (error) {
                toastr.warning(error.message, '墨提斯之镜');
            }
            return;
        } else if (action === 'delete-api-profile') {
            const profile = settings.apiProfiles.find(item => item.id === settings.activeApiProfileId);
            if (!profile) return;
            openDeleteConfirmation({ title: '删除API配置', message: `确定删除“${profile.name}”吗？`,
                detail: '删除当前配置后会切换到剩余配置；没有其他配置时清空API连接信息。',
                perform: () => {
                    deleteApiProfile(profile.id, getUiSettings());
                    markDirty();
                    resetDualApiModelState();
                    renderSettingsTab();
                },
            });
            return;
        } else if (action === 'import-dev-settings' || action === 'restore-dev-migration') {
            openDevMigrationDialog(action === 'restore-dev-migration');
            return;
        } else if (action === 'open-create-preset') {
            openCreatePresetDialog($(this).data('kind'));
            return;
        } else if (action === 'open-reference-plans') {
            renderReferencePlansDialog();
            return;
        } else if (action === 'open-create-reference') {
            openCreateReferenceDialog();
            return;
        } else if (action === 'batch-export-references') {
            openBatchReferenceExportDialog();
            return;
        } else if (action === 'check-plugin-update') {
            await checkForPluginUpdate({ force: true, userInitiated: true });
            renderUpdatesTab();
            return;
        } else if (action === 'update-plugin-now') {
            await updatePluginFromManager();
            return;
        } else if (action === 'update-plugin-direct') {
            await updatePluginFromManager({ skipCheck: true });
            return;
        } else if (action === 'open-sillytavern-extensions') {
            openExtensionManagerForUpdate();
            return;
        } else if (action === 'open-extension-manager') {
            openVersionDialog();
            return;
        } else if (action === 'import-reference-source') {
            openReferenceSourceDialog();
            return;
        } else if (action === 'import-reference') {
            const input = document.getElementById('stsc_reference_import_file');
            if (input) {
                input.value = '';
                input.click();
            }
            return;
        } else if (action === 'toggle-reference-collapse') {
            const id = $(this).closest('[data-reference-id]').data('reference-id');
            if (expandedReferenceIds.has(id)) expandedReferenceIds.delete(id);
            else expandedReferenceIds.add(id);
            renderReferencesTab();
            return;
        } else if (action === 'toggle-question-collapse') {
            const id = $(this).closest('[data-question-id]').data('question-id');
            if (expandedQuestionIds.has(id)) expandedQuestionIds.delete(id);
            else expandedQuestionIds.add(id);
            renderPresetsTab();
            return;
        } else if (action === 'toggle-temp-collapse') {
            const id = $(this).closest('[data-temp-id]').data('temp-id');
            if (expandedInstructionIds.has(id)) expandedInstructionIds.delete(id);
            else expandedInstructionIds.add(id);
            renderTemporaryTab();
            return;
        } else if (action === 'export-preset') {
            downloadPresetFile(preset);
            return;
        } else if (action === 'import-preset') {
            const input = document.getElementById('stsc_preset_import_file');
            if (input) {
                input.value = '';
                input.click();
            }
            return;
        } else if (action === 'copy-preset' && preset) {
            const copied = clone(preset);
            copied.id = uid('preset');
            copied.name = makeUniquePresetName(`${preset.name} 副本`);
            copied.builtinKey = '';
            copied.questions = copied.questions.map(q => ({ ...q, id: uid('q') }));
            copied.boundCharacterKey = '';
            copied.boundCharacterName = '';
            settings.presets.push(copied);
            if (copied.kind === 'character') settings.ui.editingCharacterPresetId = copied.id;
            else settings.ui.editingGeneralPresetId = copied.id;
        } else if (action === 'delete-preset' && preset) {
            if (preset.kind === 'general' && settings.presets.filter(x => x.kind === 'general').length <= 1) {
                toastr.warning('至少要保留一个通用预设。', '墨提斯之镜');
                return;
            }
            openDeleteConfirmation({
                title: '确认删除预设',
                message: `确定删除预设“${preset.name}”吗？`,
                detail: `其中包含 ${preset.questions.length} 个问题。`,
                perform: () => {
                    settings.presets = settings.presets.filter(x => x.id !== preset.id);
                    for (const question of preset.questions) expandedQuestionIds.delete(question.id);
                    if (preset.kind === 'general') {
                        const remaining = settings.presets.filter(x => x.kind === 'general');
                        if (settings.generalPresetId === preset.id) settings.generalPresetId = remaining[0]?.id || '';
                        settings.ui.editingGeneralPresetId = remaining[0]?.id || '';
                    } else {
                        settings.ui.editingCharacterPresetId = settings.presets.find(x => x.kind === 'character')?.id || '';
                    }
                    markDirty();
                    renderAll();
                },
            });
            return;
        } else if (action === 'set-general-preset' && preset?.kind === 'general') {
            settings.generalPresetId = preset.id;
            settings.generalEnabled = true;
            toastr.success(`已将“${preset.name}”设为当前通用预设。`, '墨提斯之镜');
        } else if (action === 'bind-current-character' && preset?.kind === 'character') {
            const character = getCurrentCharacterEntity();
            if (!character.key) {
                toastr.warning('当前页面未找到角色卡，请先进入一个角色卡聊天页面。', '墨提斯之镜');
                return;
            }
            for (const other of settings.presets.filter(x => x.kind === 'character' && x.id !== preset.id && x.boundCharacterKey === character.key)) {
                other.boundCharacterKey = '';
                other.boundCharacterName = '';
            }
            preset.boundCharacterKey = character.key;
            preset.boundCharacterName = character.name;
            settings.characterEnabled = true;
            toastr.success(`已将“${preset.name}”绑定到 ${character.name}。`, '墨提斯之镜');
        } else if (action === 'unbind-preset' && preset?.kind === 'character') {
            preset.boundCharacterKey = '';
            preset.boundCharacterName = '';
        } else if (action === 'test-preset') {
            await testCurrentPreset();
            return;
        } else if (action === 'add-question' && preset) {
            const question = createQuestion();
            preset.questions.push(question);
            expandedQuestionIds.add(question.id);
        } else if (action === 'open-batch-import' && preset) {
            openBulkImportDialog(preset);
            return;
        } else if (['delete-question', 'move-question-up', 'move-question-down'].includes(action) && preset) {
            const id = $(this).closest('[data-question-id]').data('question-id');
            const index = preset.questions.findIndex(x => x.id === id);
            const question = index >= 0 ? preset.questions[index] : null;
            if (action === 'delete-question' && question) {
                openDeleteConfirmation({
                    title: '确认删除问题',
                    message: `确定删除 Q${index + 1} 吗？`,
                    detail: String(question.text || '').trim() || '这个问题尚未填写内容。',
                    perform: () => {
                        const currentIndex = preset.questions.findIndex(item => item.id === id);
                        if (currentIndex >= 0) preset.questions.splice(currentIndex, 1);
                        expandedQuestionIds.delete(id);
                        markDirty();
                        renderAll();
                    },
                });
                return;
            }
            if (index > 0 && action === 'move-question-up') [preset.questions[index - 1], preset.questions[index]] = [preset.questions[index], preset.questions[index - 1]];
            if (index >= 0 && index < preset.questions.length - 1 && action === 'move-question-down') [preset.questions[index + 1], preset.questions[index]] = [preset.questions[index], preset.questions[index + 1]];
        } else if (action === 'move-reference-up' || action === 'move-reference-down') {
            const id = $(this).closest('[data-reference-id]').data('reference-id');
            if (!moveReferenceInGroup(id, action === 'move-reference-up' ? -1 : 1, settings)) return;
        } else if (action === 'export-reference') {
            const id = $(this).closest('[data-reference-id]').data('reference-id');
            const reference = settings.references.find(item => item.id === id);
            downloadReferenceFile(reference);
            return;
        } else if (action === 'delete-reference') {
            const id = $(this).closest('[data-reference-id]').data('reference-id');
            const reference = settings.references.find(item => item.id === id);
            if (!reference) return;
            openDeleteConfirmation({
                title: '确认删除资料库',
                message: `确定删除资料库“${reference.name}”吗？`,
                detail: `类型：${referenceTypeLabel(reference.type)}。资料内容与关联的自动自检问题都会一起删除，并从所有资料方案中移除。只想移出方案时，请使用方案内的“移出”。`,
                perform: () => {
                    settings.references = settings.references.filter(item => item.id !== id);
                    for (const plan of settings.referencePlans) plan.entries = plan.entries.filter(entry => entry.referenceId !== id);
                    expandedReferenceIds.delete(id);
                    markDirty();
                    renderAll();
                },
            });
            return;
        } else if (action === 'bind-reference-character') {
            const id = $(this).closest('[data-reference-id]').data('reference-id');
            const reference = settings.references.find(x => x.id === id);
            const character = getCurrentCharacterEntity();
            if (!reference || !character.key) {
                toastr.warning('当前页面未找到角色卡，请先进入一个角色卡聊天页面。', '墨提斯之镜');
                return;
            }
            reference.scope = 'character';
            reference.characterKey = character.key;
        } else if (action === 'add-temp') {
            const instruction = createTemporaryInstruction();
            settings.temporaryInstructions.push(instruction);
            expandedInstructionIds.add(instruction.id);
        } else if (action === 'delete-temp') {
            const id = $(this).closest('[data-temp-id]').data('temp-id');
            const instruction = settings.temporaryInstructions.find(item => item.id === id);
            if (!instruction) return;
            openDeleteConfirmation({
                title: '确认删除快捷指令',
                message: `确定删除指令“${instruction.name}”吗？`,
                detail: String(instruction.content || '').trim() || '这条指令尚未填写内容。',
                perform: () => {
                    settings.temporaryInstructions = settings.temporaryInstructions.filter(item => item.id !== id);
                    settings.pendingInstructionIds = settings.pendingInstructionIds.filter(value => value !== id);
                    settings.persistentInstructionIds = settings.persistentInstructionIds.filter(value => value !== id);
                    expandedInstructionIds.delete(id);
                    markDirty();
                    renderAll();
                },
            });
            return;
        } else {
            return;
        }

        markDirty();
        renderAll();
    });

    $('#stsc_manager_overlay').on('change', '#stsc_preset_import_file', async function () {
        const file = this.files?.[0] || null;
        this.value = '';
        await importPresetFile(file);
    });

    $('#stsc_manager_overlay').on('change', '#stsc_reference_import_file', async function () {
        const file = this.files?.[0] || null;
        this.value = '';
        await importReferenceFile(file);
    });

    $('#stsc_dialog_overlay').on('change', '[data-batch-reference-id]', function () {
        const count = $('#stsc_dialog_body [data-batch-reference-id]:checked').length;
        $('#stsc_batch_reference_count').text(`已选择 ${count} 个`);
    });

    $('#stsc_dialog_overlay').on('change', '#stsc_reference_source_kind', function () {
        if (referenceSourceDialogState) openReferenceSourceDialog(this.value === 'world' ? 'world' : 'preset');
    });

    $('#stsc_dialog_overlay').on('change', '#stsc_reference_source_book', function () {
        return selectReferenceSourceBook(this.value);
    });

    $('#stsc_dialog_overlay').on('change', '[data-reference-source-entry]', function () {
        const state = referenceSourceDialogState;
        const index = Number(this.dataset.referenceSourceEntry);
        if (!state?.entries[index]) return;
        if (this.checked) state.selected.add(index);
        else state.selected.delete(index);
        $('#stsc_reference_source_count').text(`已选择 ${state.selected.size} 条`);
        $('#stsc_dialog_footer [data-dialog-action="confirm-reference-source"]').prop('disabled', !state.selected.size);
    });

    $('#stsc_dialog_overlay').on('input', '#stsc_reference_source_search', function () {
        const state = referenceSourceDialogState;
        if (!state) return;
        const query = this.value.trim().toLowerCase();
        document.getElementById('stsc_reference_source_items')?.querySelectorAll('[data-reference-source-row]').forEach(row => {
            const entry = state.entries[Number(row.dataset.referenceSourceRow)];
            row.hidden = Boolean(entry && query && !entry.name.toLowerCase().includes(query) && !entry.content.toLowerCase().includes(query));
        });
    });

    $('#stsc_dialog_overlay').on('input', '#stsc_bulk_raw', function () {
        if (bulkDraft) bulkDraft.raw = this.value;
    });

    $('#stsc_dialog_overlay').on('input', '[data-bulk-field="text"]', function () {
        if (!bulkDraft) return;
        const index = Number($(this).closest('[data-bulk-index]').data('bulk-index'));
        if (Number.isInteger(index) && bulkDraft.items[index] !== undefined) bulkDraft.items[index] = this.value;
    });

    $('#stsc_dialog_overlay').on('keydown', '#stsc_new_preset_name', function (event) {
        if (event.key === 'Enter') {
            event.preventDefault();
            $('#stsc_dialog_overlay [data-dialog-action="create-preset"]').trigger('click');
        }
    });

    $('#stsc_dialog_overlay').on('keydown', '#stsc_new_reference_name', function (event) {
        if (event.key === 'Enter') {
            event.preventDefault();
            $('#stsc_dialog_overlay [data-dialog-action="create-reference"]').trigger('click');
        }
    });

    $('#stsc_dialog_overlay').on('click', '[data-dialog-action]', function () {
        const action = $(this).data('dialog-action');
        const settings = getUiSettings();

        if (action === 'confirm-reference-source') return confirmReferenceSourceImport();
        if (action === 'retry-reference-source-book') {
            const state = referenceSourceDialogState;
            if (state?.failed) return selectReferenceSourceBook(String(state.bookIndex));
            return;
        }

        if (action === 'confirm-import-dev-settings' || action === 'confirm-restore-dev-migration') {
            const restore = action === 'confirm-restore-dev-migration';
            try {
                const migrated = applyDevSettingsMigration({ restore });
                closeDialog();
                applyTheme(migrated);
                performSwitchTab('settings');
                renderAll();
                toastr.success(restore ? '已恢复迁入前的正式版设置。' : 'DEV 设置已迁入并保存。请在酒馆扩展页停用 DEV 并刷新页面。', '墨提斯之镜');
            } catch (error) {
                toastr.warning(error.message, '墨提斯之镜');
            }
            return;
        }

        if (action === 'unsaved-cancel') {
            pendingUnsavedAction = null;
            closeDialog();
            renderAll();
            return;
        }
        if (action === 'unsaved-discard') {
            const next = pendingUnsavedAction;
            pendingUnsavedAction = null;
            closeDialog();
            discardEditDraft();
            next?.();
            return;
        }
        if (action === 'unsaved-save') {
            const next = pendingUnsavedAction;
            pendingUnsavedAction = null;
            closeDialog();
            commitEditDraft({ notify: false });
            next?.();
            return;
        }

        if (action === 'cancel') {
            closeDialog();
            return;
        }
        if (action === 'check-plugin-update') {
            void checkForPluginUpdate({ force: true, userInitiated: true }).then(openVersionDialog);
            return;
        }
        if (action === 'update-plugin-now') {
            void updatePluginFromManager();
            return;
        }
        if (action === 'update-plugin-direct') {
            void updatePluginFromManager({ skipCheck: true });
            return;
        }
        if (action === 'open-sillytavern-extensions') {
            closeDialog();
            openExtensionManagerForUpdate();
            return;
        }
        if (action === 'open-error-help') {
            openErrorHelpDialog();
            return;
        }
        if (action === 'view-log-help') {
            openErrorHelpDialog(String($(this).data('log-id') || ''));
            return;
        }
        if (action === 'return-to-logs') {
            const logId = errorHelpState?.logId;
            openLogDialog();
            if (logId) document.getElementById('stsc_dialog_body')?.querySelectorAll('.stsc-log-item').forEach(card => {
                if (card.dataset.logId === logId) card.scrollIntoView({ block: 'nearest' });
            });
            return;
        }
        if (action === 'show-all-error-help') {
            if (errorHelpState) {
                errorHelpState.query = '';
                errorHelpState.targetIds = [];
                $('#stsc_error_help_search').val('');
                renderErrorHelpResults();
                $('#stsc_dialog_body').scrollTop(0);
            }
            return;
        }
        if (action === 'export-logs') {
            exportRuntimeLogs();
            return;
        }
        if (action === 'clear-runtime-cache') {
            dualApiModels = [];
            dualApiModelsError = '';
            dualApiModelsSignature = '';
            latestRemoteReleaseInfo = null;
            toastr.success('模型列表与更新检查缓存已清理；预设、资料库和日志未受影响。', '墨提斯之镜');
            return;
        }
        if (action === 'delete-log') {
            const id = String($(this).data('log-id') || '');
            normalizeSettings().logs = normalizeSettings().logs.filter(item => item.id !== id);
            saveSettings(); openLogDialog();
            return;
        }
        if (action === 'ask-clear-logs') {
            openDialog('清除运行日志', '<div class="stsc-delete-warning"><b>确定清除全部运行日志吗？</b><div class="stsc-muted">该操作无法撤销。</div></div>', '<button class="menu_button" type="button" data-dialog-action="cancel">取消</button><button class="menu_button stsc-danger-button" type="button" data-dialog-action="confirm-clear-logs">确认清除</button>');
            return;
        }
        if (action === 'confirm-clear-logs') {
            normalizeSettings().logs = [];
            normalizeSettings().logLastViewedAt = Date.now();
            saveSettings(); closeDialog(); renderLogBadge();
            toastr.success('运行日志已清除。', '墨提斯之镜');
            return;
        }
        if (action === 'confirm-delete') {
            const request = pendingDeleteRequest;
            pendingDeleteRequest = null;
            closeDialog();
            request?.();
            return;
        }
        if (action === 'batch-reference-select-all' || action === 'batch-reference-select-none') {
            const checked = action === 'batch-reference-select-all';
            $('#stsc_dialog_body [data-batch-reference-id]').prop('checked', checked).trigger('change');
            return;
        }
        if (action === 'confirm-batch-reference-export') {
            const ids = $('#stsc_dialog_body [data-batch-reference-id]:checked').map((_, element) => String($(element).data('batch-reference-id') || '')).get().filter(Boolean);
            const references = settings.references.filter(reference => ids.includes(reference.id));
            if (!references.length) {
                toastr.warning('请至少选择一个要导出的资料库。', '墨提斯之镜');
                return;
            }
            if (downloadReferenceBundleFile(references)) closeDialog();
            return;
        }
        if (action === 'create-preset') {
            const kind = $(this).data('kind') === 'character' ? 'character' : 'general';
            const name = String($('#stsc_new_preset_name').val() || '').trim();
            if (!name) {
                $('#stsc_new_preset_error').text('请输入预设名称。');
                return;
            }
            if (presetNameExists(name)) {
                $('#stsc_new_preset_error').text('已经存在同名预设，请换一个名称。');
                return;
            }
            const preset = createPreset(name, kind);
            settings.presets.push(preset);
            settings.ui.presetSection = kind;
            if (kind === 'character') settings.ui.editingCharacterPresetId = preset.id;
            else settings.ui.editingGeneralPresetId = preset.id;
            markDirty();
            closeDialog();
            renderAll();
            return;
        }
        if (action === 'create-reference') {
            const name = String($('#stsc_new_reference_name').val() || '').trim();
            const type = Object.hasOwn(REFERENCE_TYPE_CONFIG, $('#stsc_new_reference_type').val())
                ? $('#stsc_new_reference_type').val()
                : 'other';
            if (!name) {
                $('#stsc_new_reference_error').text('请输入资料库名称。');
                return;
            }
            if (referenceNameExists(name)) {
                $('#stsc_new_reference_error').text('已经存在同名资料库，请换一个名称。');
                return;
            }
            const reference = createReference(name, type);
            const groupId = String($('#stsc_new_reference_group').val() || '');
            if (referenceGroupsForUi(settings).some(group => group.id === groupId)) reference.groupId = groupId;
            settings.references.push(reference);
            revealReferenceGroup(reference.id, settings);
            markDirty();
            closeDialog();
            renderAll();
            setTimeout(() => document.querySelector(`[data-reference-id="${CSS.escape(reference.id)}"]`)?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' }), 0);
            return;
        }
        if (action === 'recognize-bulk') {
            if (!bulkDraft) return;
            bulkDraft.raw = String($('#stsc_bulk_raw').val() || '');
            bulkDraft.items = splitBulkQuestions(bulkDraft.raw);
            if (!bulkDraft.items.length) toastr.warning('没有识别到明显的问题，请调整原文或手动补充。', '墨提斯之镜');
            renderBulkImportDialog();
            return;
        }
        if (action === 'add-bulk-item') {
            if (!bulkDraft) return;
            bulkDraft.raw = String($('#stsc_bulk_raw').val() || bulkDraft.raw || '');
            bulkDraft.items.push('');
            renderBulkImportDialog();
            setTimeout(() => $('#stsc_dialog_body [data-bulk-field="text"]').last().trigger('focus'), 0);
            return;
        }
        if (action === 'delete-bulk-item') {
            if (!bulkDraft) return;
            const index = Number($(this).closest('[data-bulk-index]').data('bulk-index'));
            if (Number.isInteger(index)) bulkDraft.items.splice(index, 1);
            renderBulkImportDialog();
            return;
        }
        if (action === 'confirm-bulk') {
            if (!bulkDraft) return;
            const preset = settings.presets.find(x => x.id === bulkDraft.presetId);
            const items = bulkDraft.items.map(x => String(x || '').trim()).filter(Boolean);
            if (!preset || !items.length) {
                toastr.warning('没有可以导入的问题。', '墨提斯之镜');
                return;
            }
            const createdQuestions = items.map(text => createQuestion(text));
            preset.questions.push(...createdQuestions);
            for (const question of createdQuestions) expandedQuestionIds.add(question.id);
            markDirty();
            const count = items.length;
            closeDialog();
            renderAll();
            toastr.success(`已确认导入 ${count} 个问题。`, '墨提斯之镜');
        }
    });

    const refreshFloatingLayout = () => {
        applyFloatingPosition(editDraft || normalizeSettings());
        layoutFloatingPanel();
    };
    $(window).on('resize.stscFloating orientationchange.stscFloating', refreshFloatingLayout);
    window.visualViewport?.addEventListener?.('resize', refreshFloatingLayout);
    window.visualViewport?.addEventListener?.('scroll', refreshFloatingLayout);

    window.addEventListener('beforeunload', function (event) {
        if (!editDirty) return;
        event.preventDefault();
        event.returnValue = '';
    });
}


function openExtensionManagerForUpdate() {
    if (editDirty) {
        toastr.warning('当前还有未保存的插件设置，请先保存，再打开酒馆扩展页面。', '墨提斯之镜');
        return;
    }
    closeDialog();
    performCloseManager();
    const detailsButton = document.querySelector('#extensions_details');
    if (detailsButton) {
        detailsButton.click();
        return;
    }

    const menuButton = document.querySelector('#extensionsMenuButton');
    menuButton?.click?.();
    setTimeout(() => {
        const retryButton = document.querySelector('#extensions_details');
        if (retryButton) retryButton.click();
        else window.open('https://github.com/chenxyeah/SillyTavern-Self-Check', '_blank', 'noopener,noreferrer');
    }, 150);
}

async function getInstalledExtensionType() {
    const context = ctx();
    try {
        const response = await fetch('/api/extensions/discover', {
            method: 'GET',
            headers: context?.getRequestHeaders?.(),
        });
        if (!response.ok) return 'local';
        const extensions = await response.json();
        const match = Array.isArray(extensions)
            ? extensions.find(item => item?.name === `third-party/${STSC_EXTENSION_FOLDER_NAME}`)
            : null;
        return match?.type === 'global' ? 'global' : 'local';
    } catch (error) {
        console.debug('[STSC] 无法判断插件安装位置，将按本地扩展检查更新。', error);
        return 'local';
    }
}

async function fetchOwnExtensionVersion(isGlobal) {
    const context = ctx();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
        const response = await fetch('/api/extensions/version', {
            method: 'POST',
            headers: context?.getRequestHeaders?.() || { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                extensionName: STSC_EXTENSION_FOLDER_NAME,
                global: Boolean(isGlobal),
            }),
            signal: controller.signal,
        });
        if (!response.ok) {
            const detail = compactPromptText(await response.text());
            const error = new Error(detail || `HTTP ${response.status}`);
            error.httpStatus = response.status;
            throw error;
        }
        return await response.json();
    } finally {
        clearTimeout(timer);
    }
}

function compareVersions(left, right) {
    const parse = value => String(value || '')
        .trim()
        .replace(/^v/i, '')
        .split(/[.-]/)
        .map(part => (/^\d+$/.test(part) ? Number(part) : part));
    const a = parse(left);
    const b = parse(right);
    const length = Math.max(a.length, b.length);
    for (let index = 0; index < length; index += 1) {
        const av = a[index] ?? 0;
        const bv = b[index] ?? 0;
        if (typeof av === 'number' && typeof bv === 'number') {
            if (av !== bv) return av > bv ? 1 : -1;
            continue;
        }
        const result = String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: 'base' });
        if (result !== 0) return result > 0 ? 1 : -1;
    }
    return 0;
}

function decodeRemoteJsonPayload(payload) {
    if (!payload || typeof payload !== 'object' || payload.encoding !== 'base64' || typeof payload.content !== 'string') return payload;
    const binary = atob(payload.content.replace(/\s+/g, ''));
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    return JSON.parse(new TextDecoder('utf-8').decode(bytes));
}

async function fetchRemoteJsonUrl(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    const separator = url.includes('?') ? '&' : '?';
    try {
        const response = await fetch(`${url}${separator}stsc=${Date.now()}`, {
            method: 'GET',
            cache: 'no-store',
            headers: { Accept: 'application/json, application/vnd.github+json' },
            signal: controller.signal,
        });
        if (!response.ok) {
            const error = new Error(`HTTP ${response.status}`);
            error.httpStatus = response.status;
            throw error;
        }
        return decodeRemoteJsonPayload(await response.json());
    } finally {
        clearTimeout(timer);
    }
}

function fetchRemoteJsonFromMirrors(urls, label) {
    return new Promise((resolve, reject) => {
        const failures = [];
        let remaining = urls.length;
        for (const url of urls) {
            fetchRemoteJsonUrl(url).then(resolve).catch(error => {
                failures.push(error);
                remaining -= 1;
                if (remaining === 0) {
                    const combined = new Error(`${label}的 ${urls.length} 个网络地址都没有连接成功。`);
                    combined.causes = failures;
                    reject(combined);
                }
            });
        }
    });
}

function plainUpdateFailureReason(error) {
    const raw = compactPromptText(error?.message || error || '没有收到具体原因');
    const status = Number(error?.httpStatus) || Number(raw.match(/HTTP\s*(\d{3})/i)?.[1]) || 0;
    if (/AbortError|aborted|超时|timeout/i.test(raw)) return '等待超时，网络或酒馆服务没有及时回答';
    if (/Failed to fetch|NetworkError|fetch failed|network|ECONN|ENOTFOUND/i.test(raw)) return '没有连接成功，可能是网络暂时无法访问该地址';
    if (status === 401 || status === 403) return `请求被拒绝（${status}），可能是权限或网络代理限制`;
    if (status === 404) return '当前酒馆没有这个检查接口，或插件目录没有找到（404）';
    if (status >= 500) return `酒馆或远程服务内部出错（${status}）`;
    if (/Git repository|not a Git|不是.*Git/i.test(raw)) return '当前插件不是通过 Git 仓库安装，酒馆无法直接拉取更新';
    if (/\d+ 个网络地址都没有连接成功/.test(raw)) return raw;
    return raw || '没有收到具体原因';
}

async function fetchRemoteManifestVersion() {
    const manifest = await fetchRemoteJsonFromMirrors(STSC_REMOTE_MANIFEST_URLS, '远程版本号');
    const version = String(manifest?.version || '').trim();
    if (!version) throw new Error('远程版本文件已经收到，但里面没有版本号。');
    return version;
}


async function fetchRemoteReleaseInfo() {
    const info = await fetchRemoteJsonFromMirrors(STSC_REMOTE_RELEASE_URLS, '远程更新说明');
    const version = String(info?.version || '').trim();
    if (!version) throw new Error('远程更新说明已经收到，但里面没有版本号。');
    return {
        version,
        releasedAt: String(info?.releasedAt || ''),
        title: String(info?.title || ''),
        notes: releaseNotes(info),
    };
}

function markInstalledReleaseSeen() {
    const settings = normalizeSettings();
    if (!settings?.updateNotice || settings.updateNotice.lastSeenInstalledVersion === STSC_VERSION) return;
    settings.updateNotice.lastSeenInstalledVersion = STSC_VERSION;
    saveSettings();
}

function clearPluginUpdateNotice() {
    updateAvailableVersion = '';
    gitUpdateAvailable = false;
    latestRemoteReleaseInfo = null;
    renderHeaderUpdateBadge();
    $('#stsc_extensions_menu_button').removeClass('stsc-has-update').find('.stsc-menu-update-badge').remove();
    clearUpdateToast();
}

function clearUpdateToast() {
    if (updateToast) {
        try { toastr.clear(updateToast); } catch { /* 忽略旧 toast 清理失败 */ }
        updateToast = null;
    }
}

function showPluginUpdateNotice(remoteVersion = '', releaseInfo = null, { gitOnly = false } = {}) {
    const previousKey = currentUpdateNoticeKey();
    updateAvailableVersion = String(remoteVersion || releaseInfo?.version || '').trim();
    gitUpdateAvailable = Boolean(gitOnly);
    latestRemoteReleaseInfo = releaseInfo || latestRemoteReleaseInfo;
    if (!gitUpdateAvailable && (!updateAvailableVersion || compareVersions(updateAvailableVersion, STSC_VERSION) <= 0)) {
        clearPluginUpdateNotice();
        return;
    }
    if (previousKey !== currentUpdateNoticeKey()) clearUpdateToast();
    refreshPluginUpdateNotice();
}

function refreshPluginUpdateNotice() {
    renderHeaderUpdateBadge();
    const settings = normalizeSettings();
    const key = currentUpdateNoticeKey();
    if (!settings?.updateNotice?.enabled || !key) {
        clearUpdateToast();
        return;
    }
    if (settings.updateNotice.lastNotifiedVersion === key || updateToast) return;
    if (settings?.updateNotice) {
        settings.updateNotice.lastNotifiedVersion = key;
        settings.updateNotice.lastNotifiedAt = Date.now();
        saveSettings();
    }

    const toast = toastr.info(
        '墨提斯之镜有新版本可更新。',
        '',
        {
            timeOut: 0,
            extendedTimeOut: 0,
            closeButton: true,
            tapToDismiss: false,
            onclick: () => openVersionDialog(),
            onHidden: () => { if (updateToast === toast) updateToast = null; },
        },
    );
    updateToast = toast;
}

function plainExtensionUpdateFailure(error) {
    const raw = compactPromptText(error?.message || error || '没有收到具体原因');
    const status = Number(error?.httpStatus) || Number(raw.match(/HTTP\s*(\d{3})/i)?.[1]) || 0;
    if (/not a Git|Git repository|不是.*Git/i.test(raw)) return '当前插件文件夹不是通过 GitHub 仓库安装的，所以酒馆不能直接拉取更新。请到酒馆扩展页面删除后，再用 正式仓库链接重新安装。';
    if (status === 401 || status === 403) return '酒馆拒绝了更新操作。若插件安装在全局扩展目录，请使用管理员账号更新。';
    if (status === 404) return '酒馆没有找到这个插件目录，可能是插件文件夹名称被改过，或当前酒馆版本不支持这个更新接口。';
    if (status >= 500) return `酒馆没有成功拉取插件文件（返回 ${status}）。常见原因是插件不是 Git 安装、GitHub 暂时连不上，或插件目录里的 Git 状态异常。`;
    if (/AbortError|timeout|超时/i.test(raw)) return '更新等待超时，酒馆没有及时从 GitHub 拉到文件。请稍后重试或在扩展页面更新。';
    if (/Failed to fetch|NetworkError|network|连接/i.test(raw)) return '更新时没有连接成功，请检查酒馆服务器到 GitHub 的网络。';
    return `酒馆没有完成更新。酒馆给出的提示是：${raw}`;
}

async function updatePluginFromManager({ skipCheck = false } = {}) {
    if (updateCheckInFlight || updateCheckState === 'updating') return;
    if (editDirty) {
        toastr.warning('当前还有未保存的修改，请先点击“保存更改”再更新插件。', '墨提斯之镜');
        return;
    }
    if (installedExtensionGitState === 'non_git') {
        updateCheckState = 'error';
        updateCheckError = '当前插件不是通过 GitHub 仓库安装的，酒馆无法在插件内直接更新。';
        updateCheckDiagnostics = ['请打开酒馆扩展页面，删除当前插件，再使用 正式仓库链接重新安装；插件设置通常保存在酒馆设置中，不会因为重装插件文件而清空。'];
        addRuntimeLog('error', '插件更新', updateCheckError, updateCheckDiagnostics[0]);
        renderUpdatesTab();
        toastr.error(updateCheckError, '无法直接更新', { timeOut: 7000 });
        return;
    }
    if (!skipCheck && updateCheckState !== 'available' && !gitUpdateAvailable && (!updateAvailableVersion || compareVersions(updateAvailableVersion, STSC_VERSION) <= 0)) {
        await checkForPluginUpdate({ force: true, userInitiated: true });
        if (updateCheckState !== 'available') return;
    }

    updateCheckInFlight = true;
    updateCheckState = 'updating';
    updateCheckError = '';
    renderUpdatesTab();

    try {
        const installType = await getInstalledExtensionType();
        const context = ctx();
        const response = await fetch('/api/extensions/update', {
            method: 'POST',
            headers: context?.getRequestHeaders?.() || { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                extensionName: STSC_EXTENSION_FOLDER_NAME,
                global: installType === 'global',
            }),
        });
        if (!response.ok) {
            const detail = compactPromptText(await response.text());
            const error = new Error(detail || `HTTP ${response.status}`);
            error.httpStatus = response.status;
            throw error;
        }
        const result = await response.json();
        if (result?.isUpToDate) {
            if (skipCheck) {
                updateCheckState = 'latest';
                updateCheckError = '';
                updateCheckDiagnostics = [];
                clearPluginUpdateNotice();
                addRuntimeLog('info', '插件更新', '酒馆已经直接检查过插件文件，当前没有可拉取的新提交。', '当前插件已经是 Git 仓库能获取到的最新内容。');
                toastr.success('酒馆已经直接检查过，当前没有可拉取的新提交。', '插件已经是最新状态');
            } else {
                updateCheckState = 'available';
                addRuntimeLog('warning', '插件更新', '远程版本号显示有更新，但酒馆没有拉取到新提交。', '请确认插件安装分支是 main；如果仍然如此，请到酒馆扩展页面重新安装 正式仓库。');
                toastr.warning('远程版本号显示有更新，但酒馆没有拉取到新提交。请确认插件安装分支为 main，或重新安装插件。', '插件未能更新');
            }
            return;
        }

        const installedTargetVersion = gitUpdateAvailable ? '' : updateAvailableVersion;
        addRuntimeLog('info', '插件更新', `插件文件已经成功更新${installedTargetVersion ? `到 v${installedTargetVersion}` : '到远程最新提交'}。`, '页面会自动刷新并加载新版本。');
        clearPluginUpdateNotice();
        toastr.success(`已拉取新版本${installedTargetVersion ? ` v${installedTargetVersion}` : ''}，页面即将刷新。`, '插件更新成功', {
            timeOut: 1400,
            extendedTimeOut: 0,
        });
        setTimeout(() => window.location.reload(), 900);
    } catch (error) {
        updateCheckState = 'error';
        updateCheckError = plainExtensionUpdateFailure(error);
        updateCheckDiagnostics = ['可以稍后重试；也可以打开酒馆扩展页面使用酒馆自带的更新按钮。'];
        addRuntimeLog('error', '插件更新', updateCheckError, updateCheckDiagnostics[0]);
        console.error('[STSC] 插件内更新失败：', error);
        toastr.error(updateCheckError, '插件更新失败', { timeOut: 6000 });
    } finally {
        updateCheckInFlight = false;
        if (updateCheckState !== 'updating') renderUpdatesTab();
    }
}

async function checkForPluginUpdate({ force = false, userInitiated = false } = {}) {
    if (updateCheckInFlight) return;

    const now = Date.now();
    if (!force && now - lastRuntimeUpdateCheckAt < STSC_UPDATE_CHECK_INTERVAL_MS) return;
    lastRuntimeUpdateCheckAt = now;
    updateCheckInFlight = true;
    updateCheckState = 'checking';
    updateCheckError = '';
    updateCheckDiagnostics = [];
    if (initialized) renderUpdatesTab();

    const settings = normalizeSettings();
    if (settings?.updateNotice) {
        settings.updateNotice.lastCheckedAt = now;
        saveSettings();
    }

    try {
        const installType = await getInstalledExtensionType();
        const [gitResult, manifestResult, releaseResult] = await Promise.allSettled([
            fetchOwnExtensionVersion(installType === 'global'),
            fetchRemoteManifestVersion(),
            fetchRemoteReleaseInfo(),
        ]);

        const manifestVersion = manifestResult.status === 'fulfilled' ? manifestResult.value : '';
        const releaseInfo = releaseResult.status === 'fulfilled' ? releaseResult.value : null;
        const remoteVersion = [manifestVersion, releaseInfo?.version]
            .filter(Boolean)
            .sort((a, b) => compareVersions(b, a))[0] || '';
        const gitData = gitResult.status === 'fulfilled' ? gitResult.value : null;
        installedExtensionGitState = gitData?.currentCommitHash
            ? 'git'
            : (gitResult.status === 'fulfilled' && gitData?.isUpToDate === true ? 'non_git' : 'unknown');
        const semanticVersionHasUpdate = Boolean(remoteVersion && compareVersions(remoteVersion, STSC_VERSION) > 0);
        const gitHasUpdate = installedExtensionGitState === 'git' && gitData?.isUpToDate === false;
        const gitCheckUsable = installedExtensionGitState === 'git' && typeof gitData?.isUpToDate === 'boolean';

        latestRemoteReleaseInfo = releaseInfo;
        if (semanticVersionHasUpdate || gitHasUpdate) {
            updateCheckState = 'available';
            showPluginUpdateNotice(remoteVersion, releaseInfo, { gitOnly: gitHasUpdate && !semanticVersionHasUpdate });
            if (userInitiated) addRuntimeLog('info', '更新检查', `检查完成：发现新版本${remoteVersion ? ` v${remoteVersion}` : '或新的远程提交'}。`, '可以在插件的“版本更新”页面点击“立即更新”。');
        } else if (remoteVersion || gitCheckUsable) {
            updateCheckState = 'latest';
            clearPluginUpdateNotice();
            if (userInitiated) addRuntimeLog('info', '更新检查', `检查完成：当前插件 v${STSC_VERSION} 已经是最新版本。`, '不需要进行任何操作。');
        } else {
            updateCheckState = 'error';
            updateCheckError = installedExtensionGitState === 'non_git'
                ? '远程版本地址没有连接成功，而且当前插件不是 Git 安装，酒馆也无法替它检查远程提交。'
                : '插件已经尝试了多个远程地址和酒馆自身的检查接口，但这次都没有拿到结果。';
            updateCheckDiagnostics = [
                gitResult.status === 'rejected'
                    ? `酒馆自身检查：${plainUpdateFailureReason(gitResult.reason)}`
                    : installedExtensionGitState === 'non_git'
                        ? '酒馆自身检查：当前插件文件夹不是 Git 安装，无法直接比较远程提交'
                        : '酒馆自身检查：没有返回足够的信息',
                manifestResult.status === 'rejected'
                    ? `远程版本号：${plainUpdateFailureReason(manifestResult.reason)}`
                    : '远程版本号：已经读取成功',
                releaseResult.status === 'rejected'
                    ? `远程更新说明：${plainUpdateFailureReason(releaseResult.reason)}`
                    : '远程更新说明：已经读取成功',
            ];
            if (userInitiated) addRuntimeLog('warning', '更新检查', updateCheckError, `${updateCheckDiagnostics.join('；')}。可以点击“跳过检查，直接尝试更新”，或打开酒馆扩展页面。`);
        }
    } catch (error) {
        updateCheckState = 'error';
        updateCheckError = '检查更新时发生了意外问题，这不影响插件继续自检。';
        updateCheckDiagnostics = [`具体情况：${plainUpdateFailureReason(error)}`];
        if (userInitiated) addRuntimeLog('warning', '更新检查', updateCheckError, `${updateCheckDiagnostics[0]}。可以稍后重试或打开酒馆扩展页面。`);
        console.debug('[STSC] 插件更新检查失败：', error);
    } finally {
        updateCheckInFlight = false;
        if (initialized) renderUpdatesTab();
    }
}

function openManagerFromMenu() {
    markUpdateNoticeViewed('menu');
    openManager('status');
}

function addExtensionsMenuButton() {
    if ($('#stsc_extensions_menu_button').length || !$('#extensionsMenu').length) return;
    const button = $(
        `<div id="stsc_extensions_menu_button" class="list-group-item flex-container flexGap5 interactable" title="打开墨提斯之镜">
            <i class="fa-solid fa-list-check"></i>
            <span>墨提斯之镜</span>
        </div>`
    );
    button.on('click', openManagerFromMenu);
    $('#extensionsMenu').append(button);
    renderHeaderUpdateBadge();
}

async function initialize() {
    if (initialized) return;
    const context = ctx();
    if (!context) return;

    normalizeSettings();
    const html = await context.renderExtensionTemplateAsync(STSC_FOLDER, 'settings');
    // 管理器直接挂到 body，避免被“扩展”侧栏的宽度、overflow 或 transform 裁切。
    $('#stsc_manager_overlay, #stsc_dialog_overlay, #stsc_floating_root, #stsc_floating_panel').remove();
    $('body').append(html);
    removeLegacyMessageBadges();
    initialized = true;
    bindUiEvents();
    addExtensionsMenuButton();
    const events = context.eventTypes || context.event_types;
    context.eventSource.on(events.MESSAGE_RECEIVED, handleMessageReceived);
    context.eventSource.on(events.CHAT_CHANGED, onReferencePlanChatChanged);
    context.eventSource.on(events.GENERATION_ENDED, onGenerationEnded);
    context.eventSource.on(events.GENERATION_STOPPED, onGenerationStopped);

    renderAll();
    markInstalledReleaseSeen();
    setTimeout(() => void checkForPluginUpdate({ force: true }), 2500);
    if (updatePollTimer) clearInterval(updatePollTimer);
    updatePollTimer = setInterval(() => void checkForPluginUpdate(), STSC_UPDATE_CHECK_INTERVAL_MS);
    console.info(`[STSC] 墨提斯之镜 v${STSC_VERSION} 已加载。`);
}

jQuery(() => {
    const context = ctx();
    const events = context?.eventTypes || context?.event_types;
    const start = async () => {
        try {
            await initialize();
        } catch (error) {
            console.error('[STSC] 插件初始化失败：', error);
            toastr.error('墨提斯之镜 插件加载失败，请查看浏览器控制台。');
        }
    };

    if (context?.eventSource && events?.APP_READY) {
        context.eventSource.on(events.APP_READY, start);
    } else {
        start();
    }
});
