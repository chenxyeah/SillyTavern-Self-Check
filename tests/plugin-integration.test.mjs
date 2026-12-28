import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as adapters from '../api-providers.mjs';
import * as errorHelp from '../error-help.mjs';
import { createGenerationWatchdog } from '../request-lifecycle.mjs';

const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8').replace(/^import[\s\S]*?;\r?\n/gm, '');
const tick = () => new Promise(resolve => setImmediate(resolve));

// Settings, keys, personas and chat values in this suite are synthetic fixtures.
// The fake context and mocked fetch never load real account data or call providers.

function plugin() {
    const html = {};
    const events = new Map();
    const nodes = new Map();
    const notices = [];
    const updateToasts = [];
    const clearedToasts = [];
    const classes = new Map();
    const requestBodies = [];
    const st = { extensionSettings: {}, chat: [], saveSettingsDebounced() {}, getRequestHeaders: () => ({ 'X-CSRF-Token': 'LOCAL' }) };
    const $ = selector => {
        const chain = new Proxy({}, { get(_target, method) {
            if (method === 'toggleClass') return (name, enabled) => { classes.set(selector + ':' + name, Boolean(enabled)); return chain; };
            if (method === 'data' && typeof selector === 'object') return key => selector.data?.[key];
            if (method === 'on') return (types, delegate, handler) => {
                const target = typeof delegate === 'string' ? delegate : selector;
                const callback = handler || delegate;
                for (const type of types.split(' ')) events.set(type + ':' + target, callback);
                return chain;
            };
            if (method === 'html') return value => { if (value !== undefined) html[selector] = value; return chain; };
            if (method === 'val') return value => { if (value !== undefined && nodes.has(String(selector).slice(1))) nodes.get(String(selector).slice(1)).value = value; return chain; };
            return () => chain;
        } });
        return chain;
    };
    for (const id of ['stsc_dual_model', 'stsc_refresh_models', 'stsc_dual_model_status', 'stsc_dual_model_manual', 'stsc_test_api_connection', 'stsc_api_profile_name']) {
        nodes.set(id, { innerHTML: '', disabled: false, value: '', textContent: '', classList: { toggle() {} } });
    }
    const scope = { ...adapters, ...errorHelp, createGenerationWatchdog, $, jQuery() {}, URL, AbortController, structuredClone, Error, TypeError,
        setTimeout: (fn, delay) => { const timer = setTimeout(fn, delay); timer.unref(); return timer; }, clearTimeout,
        document: { getElementById: id => nodes.get(id) || null },
        window: { addEventListener() {} },
        SillyTavern: { getContext: () => st },
        toastr: { success: message => notices.push(message), error: message => notices.push(message), warning: message => notices.push(message),
            info: (message, title, options) => { const toast = { message, title, options }; updateToasts.push(toast); return toast; },
            clear: toast => { clearedToasts.push(toast); } },
        fetch: async (_url, options) => { requestBodies.push(JSON.parse(options.body)); return new Response(JSON.stringify({ data: [{ id: 'listed-model' }] })); },
    };
    scope.requestProvider = (route, body, options) => adapters.requestProvider(route, body, { ...options, fetchImpl: scope.fetch });
    scope.testConnection = (config, options) => adapters.testConnection(config, { ...options, fetchImpl: scope.fetch });
    const context = vm.createContext(scope);
    vm.runInContext(source, context);
    const run = code => vm.runInContext(code, context);
    run(`editDraft = clone(DEFAULT_SETTINGS); editDraft.mode = 'dual_api';
        editDraft.dualApi = { ...editDraft.dualApi, endpoint: 'https://custom.example/v1', apiKey: 'TEST_SECRET', model: 'private-model' };
        updateSaveState = () => {}; devMigrationSettingsHtml = () => ''; bindUiEvents();`);
    return { run, scope, st, html, nodes, notices, requestBodies, updateToasts, clearedToasts, classes,
        toggleUpdateNotice(checked) { return events.get('change:#stsc_update_notices_enabled').call({ checked }); },
        event(type, id, value) { return events.get(type + ':' + id).call({ value, checked: value }, { type }); },
        action(action, referenceId) { return events.get('click:[data-action]').call({ data: { action, 'reference-id': referenceId } }); },
        dialogAction(action, data = {}) { return events.get('click:[data-dialog-action]').call({ data: { 'dialog-action': action, ...data } }); },
        planAction(action, referenceId) { return events.get('click:[data-plan-action]').call({ data: { 'plan-action': action, 'plan-reference-id': referenceId } }); },
        groupAction(action, id = '') { return events.get('click:[data-reference-group-action]').call({data:{'reference-group-action':action,'group-id':id}}); },
        sourceEntry(index, checked) { return events.get('change:[data-reference-source-entry]').call({ dataset: { referenceSourceEntry: String(index) }, checked }); },
        managerInstruction(id, value) { const element={value,data:{'temp-id':id}}; events.get('change:[data-manager-instruction-mode]').call(element); return element.value; },
        planField(field, referenceId, checked) { return events.get('change:[data-plan-field]').call({ checked, data: { 'plan-field': field, 'plan-reference-id': referenceId } }); }
    };
}

function groupApp() {
    const app = plugin();
    app.run(`editDraft.references=['a','b','c'].map(id=>({...createReference('资料'+id),id,content:'CONTENT-'+id,addToCheck:true}));`);
    return app;
}

function referenceSourceApp() {
    const app = plugin();
    app.st.mainApi = 'openai';
    app.st.chatCompletionSettings = {
        preset_settings_openai: '<我的预设>',
        prompts: [
            { identifier: 'a', name: '<描写风格>', content: '  保留原文 {{char}}\n\n第二段  ' },
            { identifier: 'b', name: '节奏', content: '对话不要堆叠' },
            { identifier: 'marker', name: '动态占位', marker: true, content: '不是可复制条目' },
            { identifier: 'blank', content: '  ' },
            { identifier: 'c', content: '未列入提示顺序' },
        ],
        prompt_order: [{ character_id: 100001, order: [{ identifier: 'b', enabled: false }, { identifier: 'a', enabled: true }] }],
    };
    return app;
}

test('reference library entry reads the live chat completion preset and offers disabled text without markers', async () => {
    const app = referenceSourceApp();
    app.run('renderReferencesTab(); renderPresetsTab()');
    assert.match(app.html['#stsc_tab_references'], /data-action="import-reference-source"/);
    assert.doesNotMatch(app.html['#stsc_tab_presets'], /import-reference-source/);
    await app.action('import-reference-source');
    const body = app.html['#stsc_dialog_body'];
    assert.match(body, /&lt;我的预设&gt;/);
    assert.match(body, /&lt;描写风格&gt;/);
    assert.doesNotMatch(body, /动态占位|不是可复制条目/);
    assert.equal(app.run('JSON.stringify(referenceSourceDialogState.entries.map(item => [item.name, item.disabled]))'),
        JSON.stringify([['节奏', true], ['<描写风格>', false], ['预设条目 3', true]]));
    assert.equal(app.run('referenceSourceDialogState.selected.size'), 0);
    assert.match(app.html['#stsc_dialog_footer'], /confirm-reference-source" disabled/);
    assert.equal(app.requestBodies.length, 0);
});

test('selected preset entries are independent disabled draft copies in the default group, without questions or overwrite', async () => {
    const app = referenceSourceApp();
    const original = JSON.stringify(app.st.chatCompletionSettings);
    app.run(`editDraft.references.push({...createReference('节奏'),content:'旧正文'});
        g=setReferenceGroupName('别的分组');referenceGroupFilter=g.id;collapsedReferenceGroupIds.add('');
        applyTheme=renderAll=refreshPluginUpdateNotice=()=>{};`);
    const presetsBefore = app.run('JSON.stringify([editDraft.generalPresets, editDraft.characterPresets])');
    await app.action('import-reference-source');
    app.sourceEntry(2, true);
    app.sourceEntry(2, false);
    app.sourceEntry(1, true);
    app.sourceEntry(0, true);
    app.dialogAction('confirm-reference-source');
    assert.equal(app.run('JSON.stringify(editDraft.references.map(r=>[r.name,r.content,r.groupId,r.enabled,r.addToCheck]))'), JSON.stringify([
        ['节奏', '旧正文', '', true, false], ['节奏 2', '对话不要堆叠', '', false, false],
        ['<描写风格>', '  保留原文 {{char}}\n\n第二段  ', '', false, false],
    ]));
    assert.equal(app.run('JSON.stringify([editDraft.generalPresets, editDraft.characterPresets])'), presetsBefore);
    assert.equal(app.run('referenceGroupFilter'), null);
    assert.equal(app.run("collapsedReferenceGroupIds.has('')"), false);
    assert.equal(app.run('normalizeSettings().references.length'), 0);
    assert.equal(app.run('editDirty'), true);
    assert.equal(JSON.stringify(app.st.chatCompletionSettings), original);
    app.run('commitEditDraft({notify:false});beginEditSession()');
    assert.equal(app.run('editDraft.references.length'), 3);
    assert.equal(app.run('getActiveReferences().some(r=>r.name==="节奏 2")'), false);
    assert.equal(app.requestBodies.length, 0);
});

test('world source lists books, reads only the selected book and imports only selected text', async () => {
    const app = referenceSourceApp();
    const reads = [];
    const book = { entries: {
        0: { comment: '第二条', content: '不会导入的文本', displayIndex: 2 },
        1: { comment: ' ', key: ['<词>'], content: '原始正文', disable: true, constant: true, position: 9, displayIndex: 1 },
        2: { comment: '空正文', content: '  ' },
    } };
    const original = JSON.stringify(book);
    app.st.getWorldInfoNames = () => ['<书甲>', '书乙', '书乙'];
    app.st.loadWorldInfo = async name => { reads.push(name); return book; };
    await app.action('import-reference-source');
    app.event('change', '#stsc_reference_source_kind', 'world');
    assert.match(app.html['#stsc_dialog_body'], /&lt;书甲&gt;/);
    assert.deepEqual(reads, []);
    await app.event('change', '#stsc_reference_source_book', '1');
    assert.deepEqual(reads, ['书乙']);
    assert.match(app.html['#stsc_dialog_body'], /&lt;词&gt;/);
    assert.match(app.html['#stsc_dialog_body'], /原条目已关闭/);
    assert.doesNotMatch(app.html['#stsc_dialog_body'], /空正文/);
    app.sourceEntry(0, true);
    app.dialogAction('confirm-reference-source');
    assert.equal(app.run('editDraft.references.length'), 1);
    assert.equal(app.run('JSON.stringify(editDraft.references.map(r=>[r.name,r.content,r.groupId,r.enabled,r.addToCheck,r.type]))'),
        JSON.stringify([['<词>', '原始正文', '', false, false, 'other']]));
    assert.equal(app.run("Object.hasOwn(editDraft.references[0],'constant')"), false);
    assert.equal(JSON.stringify(book), original);
});

test('older host world selector fallback works when the current backend has no prompt entries', async () => {
    const app = referenceSourceApp();
    app.st.mainApi = 'textgenerationwebui';
    app.nodes.set('world_editor_select', { options: [{ value: '', textContent: '请选择' }, { value: '0', textContent: '旧版世界书' }] });
    app.st.loadWorldInfo = async () => ({ entries: [] });
    await app.action('import-reference-source');
    assert.match(app.html['#stsc_dialog_body'], /未能读取当前聊天补全预设/);
    app.event('change', '#stsc_reference_source_kind', 'world');
    assert.match(app.html['#stsc_dialog_body'], /旧版世界书/);
    await app.event('change', '#stsc_reference_source_book', '0');
    assert.match(app.html['#stsc_dialog_body'], /没有可复制的正文条目/);
    assert.equal(app.run('editDraft.references.length'), 0);
});

test('switching books and closing the dialog discard stale responses and selections', async () => {
    const app = referenceSourceApp();
    app.st.getWorldInfoNames = () => ['慢的书', '快的书'];
    let finish;
    app.st.loadWorldInfo = name => name === '慢的书' ? new Promise(resolve => { finish = resolve; }) : Promise.resolve({ entries: [{ content: '快的正文' }] });
    await app.action('import-reference-source');
    app.event('change', '#stsc_reference_source_kind', 'world');
    const pending = app.event('change', '#stsc_reference_source_book', '0');
    await app.event('change', '#stsc_reference_source_book', '1');
    app.sourceEntry(0, true);
    finish({ entries: [{ content: '慢的正文' }] });
    await pending;
    assert.match(app.html['#stsc_dialog_body'], /快的正文/);
    assert.doesNotMatch(app.html['#stsc_dialog_body'], /慢的正文/);
    const pendingAfterClose = app.event('change', '#stsc_reference_source_book', '0');
    assert.equal(app.run('referenceSourceDialogState.selected.size'), 0);
    app.dialogAction('cancel');
    finish({ entries: [{ content: '慢的正文' }] });
    await pendingAfterClose;
    assert.equal(app.run('referenceSourceDialogState'), null);
    assert.equal(app.run('editDraft.references.length'), 0);
});

test('failed book reads are retryable; search retains checked items and cancel adds nothing', async () => {
    const app = referenceSourceApp();
    app.st.getWorldInfoNames = () => ['失败后可重试'];
    let attempt = 0;
    app.st.loadWorldInfo = async () => {
        if (!attempt++) throw new Error('private server error');
        return { entries: [{ content: '首先' }, { content: '然后' }] };
    };
    await app.action('import-reference-source');
    app.event('change', '#stsc_reference_source_kind', 'world');
    await app.event('change', '#stsc_reference_source_book', '0');
    assert.match(app.html['#stsc_dialog_body'], /读取世界书失败/);
    assert.doesNotMatch(app.html['#stsc_dialog_body'], /private server error/);
    await app.dialogAction('retry-reference-source-book');
    const rows = [0, 1].map(index => ({ dataset: { referenceSourceRow: String(index) } }));
    app.nodes.set('stsc_reference_source_items', { querySelectorAll: () => rows });
    app.sourceEntry(0, true);
    app.event('input', '#stsc_reference_source_search', '然后');
    assert.deepEqual(rows.map(row => row.hidden), [true, false]);
    assert.equal(app.run('referenceSourceDialogState.selected.has(0)'), true);
    app.dialogAction('cancel');
    assert.equal(app.run('editDirty'), false);
    assert.equal(app.run('editDraft.references.length'), 0);
});

test('legacy library and malformed groups normalize to safe default membership without losing content', () => {
    const app = groupApp();
    app.run(`legacy=clone(editDraft);delete legacy.referenceGroups; delete legacy.references[0].groupId;
        legacy.references[1].groupId='missing';ctx().extensionSettings[STSC_MODULE]=legacy;normalizeSettings();`);
    assert.equal(app.run('JSON.stringify(normalizeSettings().references.map(x=>[x.id,x.groupId,x.content]))'),
        JSON.stringify([['a','','CONTENT-a'],['b','','CONTENT-b'],['c','','CONTENT-c']]));
    app.run(`legacy.referenceGroups=[null,[],{id:'g',name:'有效'},{id:'g',name:'重复ID'},
        {id:'x',name:' 有效 '},{id:'*',name:'保留ID'},{id:'d',name:'默认分组'},{id:'bad',name:{}}];
        legacy.references[0].groupId='g';legacy.references[1].groupId='x';normalizeSettings();`);
    assert.equal(app.run('JSON.stringify(legacy.referenceGroups)'),JSON.stringify([{id:'g',name:'有效'}]));
    assert.equal(app.run('legacy.references[0].groupId'),'g');
    assert.equal(app.run('legacy.references[1].groupId'),'');
    assert.equal(app.run('legacy.references.length'),3);
});

test('group names validate create/rename, reserve default and keep IDs stable', () => {
    const app = groupApp();
    for (const name of ['', ' ', '默认分组', 'a'.repeat(81)]) assert.throws(()=>app.run(`setReferenceGroupName(${JSON.stringify(name)})`));
    app.run(`g=setReferenceGroupName(' 文风 ');id=g.id;setReferenceGroupName('文风改名',g.id)`);
    assert.equal(app.run('g.name'),'文风改名');
    assert.equal(app.run('g.id===id'),true);
    assert.throws(()=>app.run("setReferenceGroupName(' 文风改名 ')") );
    assert.throws(()=>app.run("setReferenceGroupName('默认分组',g.id)"));
    assert.throws(()=>app.run("setReferenceGroupName('不能改默认','')"));
    assert.equal(app.run("deleteReferenceGroup('')"),false);
});

test('bulk group movement only changes membership, never activation, content, question order or plan binding', () => {
    const app = groupApp();
    app.run(`g=setReferenceGroupName('PRIVATE_FOLDER_LABEL');
        plan=createReferencePlan('方案',['c','a']);editDraft.defaultReferencePlanId=plan.id;
        editDraft.referencePlanBindings=[{characterKey:'character:a.png',planId:plan.id,characterName:'角色'}];
        beforePlans=JSON.stringify([editDraft.referencePlans,editDraft.referencePlanBindings]);
        beforeOrder=getActiveReferences(editDraft).map(x=>x.id).join(',');
        beforePrompt=buildDualApiReferenceContext(getActiveReferences(editDraft));
        beforeFields=JSON.stringify(editDraft.references.map(({groupId,...rest})=>rest));
        moved=moveReferencesToGroup(['a','b','a','missing'],g.id);`);
    assert.equal(app.run('moved'),2);
    assert.equal(app.run('JSON.stringify(editDraft.references.map(({groupId,...rest})=>rest))'),app.run('beforeFields'));
    assert.equal(app.run('JSON.stringify([editDraft.referencePlans,editDraft.referencePlanBindings])'),app.run('beforePlans'));
    assert.equal(app.run("getActiveReferences(editDraft).map(x=>x.id).join(',')"),app.run('beforeOrder'));
    assert.equal(app.run('buildDualApiReferenceContext(getActiveReferences(editDraft))'),app.run('beforePrompt'));
    assert.equal(app.run("moveReferencesToGroup(['a'],g.id)"),0);
    assert.throws(()=>app.run("moveReferencesToGroup(['c'],'unknown')"));
    assert.equal(app.requestBodies.length,0);
});

test('delete group moves all members to default without deleting references, plans or content', () => {
    const app = groupApp();
    app.run(`g=setReferenceGroupName('待删除');moveReferencesToGroup(['a','c'],g.id);
        p=createReferencePlan('引用方案',['a','c']);beforePlan=JSON.stringify(p);
        referenceGroupFilter=g.id;collapsedReferenceGroupIds.add(g.id);deleted=deleteReferenceGroup(g.id);`);
    assert.equal(app.run('deleted'),true);
    assert.equal(app.run('editDraft.references.length'),3);
    assert.equal(app.run('editDraft.references.every(x=>x.groupId==="")'),true);
    assert.equal(app.run('JSON.stringify(p)'),app.run('beforePlan'));
    assert.equal(app.run('referenceGroupFilter'),'');
    assert.equal(app.run('collapsedReferenceGroupIds.has(g.id)'),false);
});

test('group changes remain drafts, survive save/reopen and are restored by discard', () => {
    const app = groupApp();
    app.run(`ctx().extensionSettings[STSC_MODULE]=clone(editDraft);
        applyTheme=renderAll=refreshPluginUpdateNotice=()=>{};
        g=setReferenceGroupName('已保存');moveReferencesToGroup(['b'],g.id);markDirty();`);
    assert.equal(app.run('normalizeSettings().referenceGroups.length'),0);
    app.run('commitEditDraft({notify:false});beginEditSession()');
    assert.equal(app.run('editDraft.referenceGroups[0].name'),'已保存');
    assert.equal(app.run('editDraft.references[1].groupId'),app.run('g.id'));
    app.run('deleteReferenceGroup(g.id);markDirty();discardEditDraft()');
    assert.equal(app.run('editDraft.referenceGroups.length'),1);
    assert.equal(app.run('editDraft.references[1].groupId'),app.run('g.id'));
    assert.equal(app.run('editDirty'),false);
});

test('group filter/collapse are display-only, escape names and reveal hidden library source from plans', () => {
    const app = groupApp();
    app.run(`g=setReferenceGroupName('<img onerror=x>');moveReferencesToGroup(['b'],g.id);renderReferencesTab()`);
    assert.ok(app.html['#stsc_tab_references'].includes('&lt;img onerror=x&gt;'));
    assert.ok(!app.html['#stsc_tab_references'].includes('<img onerror=x>'));
    app.event('change','#stsc_reference_group_filter',app.run('g.id'));
    assert.ok(app.html['#stsc_tab_references'].includes('data-reference-id="b"'));
    assert.ok(!app.html['#stsc_tab_references'].includes('data-reference-id="a"'));
    app.groupAction('toggle',app.run('g.id'));
    assert.ok(app.html['#stsc_tab_references'].includes('stsc-reference-group-content" hidden'));
    app.run("revealReferenceGroup('b');renderReferencesTab()");
    assert.equal(app.run('referenceGroupFilter'),null);
    assert.equal(app.run('collapsedReferenceGroupIds.has(g.id)'),false);
    assert.equal(app.run('editDirty'),false);
    assert.equal(app.requestBodies.length,0);
});

test('group-aware ordering only swaps same-group peers and preserves other slots and plan order', () => {
    const app = groupApp();
    app.run(`g=setReferenceGroupName('另一组');moveReferencesToGroup(['b'],g.id);
        p=createReferencePlan('固定顺序',['a','b','c']);before=JSON.stringify(p);renderReferencesTab();`);
    assert.equal(app.run("moveReferenceInGroup('b',-1)"),false);
    assert.equal(app.run("moveReferenceInGroup('b',1)"),false);
    app.action('move-reference-up','c');
    assert.equal(app.run('editDraft.references.map(x=>x.id).join(",")'),'c,b,a');
    assert.equal(app.run('JSON.stringify(p)'),app.run('before'));
    assert.equal(app.run("moveReferenceInGroup('c',-1)"),false);
});

test('group actions create/rename in draft; deletion needs confirmation and cancel is safe', () => {
    const app = groupApp();
    app.nodes.set('stsc_reference_group_name',{value:'新分组'});
    app.groupAction('confirm-new');
    const id=app.run('editDraft.referenceGroups[0].id');
    app.nodes.get('stsc_reference_group_name').value='改名后';
    app.groupAction('confirm-rename',id);
    assert.equal(app.run('editDraft.referenceGroups[0].name'),'改名后');
    app.groupAction('delete',id);
    assert.equal(app.run('editDraft.referenceGroups.length'),1);
    app.dialogAction('cancel');
    assert.equal(app.run('editDraft.referenceGroups.length'),1);
    app.groupAction('delete',id);
    app.dialogAction('confirm-delete');
    assert.equal(app.run('editDraft.referenceGroups.length'),0);
});

test('library exports never leak local group identifiers and imported reference records retain old format', () => {
    const app = groupApp();
    app.run(`g=setReferenceGroupName('PRIVATE_GROUP');moveReferencesToGroup(['a'],g.id);
        payload=makeReferenceExportPayload(editDraft.references[0]);
        imported=validateImportedReferencePayload(payload);`);
    assert.ok(!app.run('JSON.stringify(payload)').includes('groupId'));
    assert.ok(!app.run('JSON.stringify(payload)').includes('PRIVATE_GROUP'));
    assert.equal(app.run('createReference().groupId'),'');
    assert.equal(app.run('imported.references[0].content'),'CONTENT-a');
});

function promptSourceApp() {
    const app = plugin();
    app.st.characters = [{name:'角色本人',avatar:'character.png',description:'真实角色设定'}];
    app.st.characterId=0;
    app.run(`general=createPreset('默认通用自检_SOURCE_GENERAL','general');
        general.questions=[createQuestion('本轮是否替用户做决定？','open','standard',true)];
        character=createPreset('角色自检预设_SOURCE_CHARACTER','character');
        character.boundCharacterKey='character:character.png';
        character.questions=[createQuestion('角色本轮应如何回应？','open','detailed',false)];
        editDraft.presets=[general,character]; editDraft.generalPresetId=general.id;
        questions=getActiveQuestions(editDraft);
        parsed=parseModelOutput('<stsc_self_check><item id="q1"><answer>不得替用户做决定。</answer><evidence>用户没有选择行动。</evidence></item><item id="q2"><answer>角色应平静回应。</answer></item></stsc_self_check>',questions);`);
    return app;
}

test('log dialog includes guide entry, normal logs have no view button, and problems do', () => {
    const app=plugin();
    app.run(`openLogDialog(); normalLog={id:'ok',level:'info',stage:'本轮结果',message:'正常完成'};
        problemLog={id:'bad',level:'warning',stage:'本轮结果',message:'自检格式不完整',helpIds:[7]};`);
    assert.ok(app.html['#stsc_dialog_footer'].includes('open-error-help'));
    assert.ok(!app.run('runtimeLogHtml(normalLog)').includes('view-log-help'));
    assert.ok(app.run('runtimeLogHtml(problemLog)').includes('view-log-help'));
    assert.ok(app.run('runtimeLogHtml(problemLog)').includes('delete-log'));
    assert.ok(app.run('runtimeLogHtml({id:"unknown",level:"error",stage:"unknown"})').includes('view-log-help'));
});

test('guide opens, searches title/number only and resets without modifying logs/settings', () => {
    const app=plugin();
    app.run('normalizeSettings()');
    const before=app.run('JSON.stringify(normalizeSettings())');
    app.dialogAction('open-error-help');
    assert.equal((app.html['#stsc_error_help_results'].match(/data-help-id=/g)||[]).length,52);
    app.event('input','#stsc_error_help_search','47');
    assert.match(app.html['#stsc_error_help_results'],/data-help-id="47" open/);
    assert.equal((app.html['#stsc_error_help_results'].match(/data-help-id=/g)||[]).length,1);
    for(const label of ['适用','影响','原因','处理']) assert.ok(app.html['#stsc_error_help_results'].includes('<dt>'+label+'</dt>'));
    app.event('input','#stsc_error_help_search','检查更新');
    assert.ok(app.html['#stsc_error_help_results'].includes('data-help-id="47"'));
    app.event('input','#stsc_error_help_search','稍后重试');
    assert.ok(app.html['#stsc_error_help_results'].includes('没有匹配的标题'));
    app.dialogAction('show-all-error-help');
    assert.equal((app.html['#stsc_error_help_results'].match(/data-help-id=/g)||[]).length,52);
    assert.equal(app.run('JSON.stringify(normalizeSettings())'),before);
    assert.equal(app.requestBodies.length,0);
});

test('view button opens exact stored entry, multiple causes, and unknown legacy help safely', () => {
    const app=plugin();
    app.run(`normalizeSettings().logs=[{id:'matched',level:'warning',helpIds:[7]}, {id:'multi',level:'error',helpIds:[23,34]}, {id:'unknown',level:'error',stage:'unknown',message:'UNKNOWN'}, {id:'xss',level:'warning',stage:'unknown',message:'<img src=x>'}];`);
    app.dialogAction('view-log-help',{'log-id':'matched'});
    assert.match(app.html['#stsc_error_help_results'],/data-help-id="7" open/);
    assert.equal((app.html['#stsc_error_help_results'].match(/data-help-id=/g)||[]).length,1);
    app.dialogAction('view-log-help',{'log-id':'multi'});
    assert.equal((app.html['#stsc_error_help_results'].match(/data-help-id=/g)||[]).length,2);
    assert.ok(app.html['#stsc_error_help_results'].includes('data-help-id="23"'));
    assert.ok(app.html['#stsc_error_help_results'].includes('data-help-id="34"'));
    app.dialogAction('view-log-help',{'log-id':'unknown'});
    assert.ok(app.html['#stsc_dialog_body'].includes('无法精确匹配'));
    app.dialogAction('view-log-help',{'log-id':'removed'});
    assert.ok(app.html['#stsc_dialog_body'].includes('日志已不存在'));
    app.dialogAction('return-to-logs');
    assert.ok(app.html['#stsc_dialog_body'].includes('&lt;img'));
    assert.ok(!app.html['#stsc_dialog_body'].includes('<img'));
    assert.equal(app.run('errorHelpState'),null);
    assert.equal(app.run('normalizeSettings().logs.length'),4);
});

test('new logs save safe help IDs before compacting/truncation; result mapping keeps source of warning', () => {
    const app=plugin();
    app.run(`addRuntimeLog('warning','自检API','TEST_MESSAGE','TEST_HANDLING',[23,34,999]);`);
    assert.equal(app.run('JSON.stringify(normalizeSettings().logs[0].helpIds)'),'[23,34]');
    app.run(`addGenerationResultLog({mode:'dual_api',status:'format_error',answeredCount:2,expectedCount:2,formatIssues:['酒馆主API意外重复输出了自检内容，插件已自动移除。']},'正文');`);
    assert.equal(app.run('JSON.stringify(normalizeSettings().logs[0].helpIds)'),'[7]');
    app.run(`addGenerationResultLog({mode:'dual_api',status:'dual_ok',answeredCount:2,expectedCount:2,formatIssues:[],previousReview:{status:'content_missing'}},'正文');`);
    assert.equal(app.run('JSON.stringify(normalizeSettings().logs[0].helpIds)'),'[11]');
    assert.ok(app.run('runtimeLogHtml(normalizeSettings().logs[0])').includes('view-log-help'));
});

function assertNoPresetSources(text) {
    assert.ok(!/<source\b/i.test(text));
    for (const label of ['默认通用自检_SOURCE_GENERAL','角色自检预设_SOURCE_CHARACTER','通用自检预设-','角色自检预设-']) {
        assert.ok(!text.includes(label), 'model prompt must omit generated provenance: '+label);
    }
}

test('question serialization omits preset source metadata but preserves task text, numbering and requirements', () => {
    const app=promptSourceApp();
    const before=app.run('JSON.stringify(questions)');
    const xml=app.run('buildQuestionXml(questions)');
    assertNoPresetSources(xml);
    assert.ok(xml.includes('<question id="q1" index="1" evidence_required="true">'));
    assert.ok(xml.includes('<question id="q2" index="2" evidence_required="false">'));
    assert.ok(xml.includes('<text>本轮是否替用户做决定？</text>'));
    assert.ok(xml.includes('<required_fields>answer,evidence</required_fields>'));
    assert.ok(xml.includes('<required_fields>answer</required_fields>'));
    assert.ok(xml.includes('<type>'));
    assert.ok(xml.includes('<length>'));
    assert.equal(app.run('JSON.stringify(questions)'),before);
    assertNoPresetSources(app.run('buildSinglePrompt(questions)'));
});

test('single API prompt asks for visible final answers before unchanged story formatting, not internal reasoning', () => {
    const app = promptSourceApp();
    const prompt = app.run('buildSinglePrompt(questions)');
    for (const rule of ['自检答案 → 正文', '不能只在内部完成检查后直接输出正文',
        '正文应落实这些结论', '不要求跳过已有流程', '正常闭合',
        'think/thinking/reasoning/analysis', '正文保留原有格式', '不加入说明文字或代码围栏']) {
        assert.ok(prompt.includes(rule), rule);
    }
    assert.ok(!prompt.includes('输出任何角色扮演正文、对白、动作描写、状态栏、HTML、XML'));
    assert.ok(!prompt.includes('无需依据：<item'));
    assert.ok(!prompt.includes('需要依据：<item'));
    assertNoPresetSources(prompt);
    assert.equal(app.requestBodies.length, 0);
});

test('single API template matches every actual item ID and evidence flag for one, six and many questions', () => {
    const app = plugin();
    for (const count of [1, 6, 32]) for (const evidenceMode of ['none', 'all', 'mixed']) {
        app.run(`templateQuestions = Array.from({length:${count}}, (_,i) => ({
            ...createQuestion('题目'+(i+1),'open','standard',false),
            id:'saved-id-'+(100+i), source:'SHOULD_NOT_BE_SENT',
            requireEvidence:${evidenceMode === 'all' ? 'true' : evidenceMode === 'mixed' ? 'i%2===0' : 'false'}
        }));`);
        const prompt = app.run('buildSinglePrompt(templateQuestions)');
        const template = prompt.match(/^<stsc_self_check>\n[\s\S]*?^<\/stsc_self_check>/m)?.[0];
        assert.ok(template);
        assert.equal((template.match(/<item\b/g) || []).length, count);
        for (let i = 0; i < count; i++) {
            const item = template.match(new RegExp('<item id="q' + (i + 1) + '">([\\s\\S]*?)</item>'))?.[1];
            assert.ok(item);
            assert.equal(item.includes('<evidence>'), evidenceMode === 'all' || (evidenceMode === 'mixed' && i % 2 === 0));
        }
        assert.ok(prompt.includes('全部' + count + '题'));
        assert.ok(!prompt.includes('saved-id-'));
        assert.ok(!prompt.includes('SHOULD_NOT_BE_SENT'));
        assert.ok(!template.includes('id="q' + (count + 1) + '"'));
        assert.ok(prompt.indexOf('本轮问题：') < prompt.indexOf('自检格式模板'));
        assert.ok(prompt.endsWith('正文保留原有格式，不套用新的插件标签。'));
    }
});

test('compact single questions preserve exact text, type, length, order and evidence without mutating saved questions', () => {
    const app = plugin();
    app.run(`singleQuestions = ['brief','standard','detailed'].flatMap(length => [false,true].map(requireEvidence => ({
        ...createQuestion('原文 & <tag> "引号"\\n第二行',requireEvidence?'boolean':'open',length,requireEvidence),
        source:'PRIVATE_PRESET_NAME'
    })));`);
    const before = app.run('JSON.stringify(singleQuestions)');
    const prompt = app.run('buildSinglePrompt(singleQuestions)');
    for (let i = 0; i < 6; i++) {
        const question = prompt.match(new RegExp('<question id="q' + (i + 1) + '"[^>]*>[\\s\\S]*?</question>'))?.[0];
        assert.ok(question);
        assert.ok(question.includes('type="' + (i % 2 ? 'boolean' : 'open') + '"'));
        assert.ok(question.includes('evidence_required="' + Boolean(i % 2) + '"'));
        assert.ok(question.includes(app.run('escapeXml(singleQuestions[' + i + '].text)')));
        assert.ok(question.includes('<length>' + app.run('lengthInstruction(singleQuestions[' + i + '].length)') + '</length>'));
    }
    for (const rule of ['answer以“是”或“否”开头', '不得只写“已注意”“会遵守”', '同一item内必须另写非空evidence']) {
        assert.ok(prompt.includes(rule));
    }
    assert.ok(!prompt.includes('<required_fields>'), 'shared field rules should not be repeated in each single-call question');
    assert.ok(!prompt.includes('PRIVATE_PRESET_NAME'));
    assert.equal(app.run('JSON.stringify(singleQuestions)'), before);
});

test('single answer template stays compatible with existing parser and preserves roleplay body formatting', () => {
    const app = promptSourceApp();
    app.run(`singlePrompt = buildSinglePrompt(questions);
        template = singlePrompt.match(/^<stsc_self_check>\\n[\\s\\S]*?^<\\/stsc_self_check>/m)[0];
        answerText = template.replaceAll('本题的具体结论','本轮不替用户做决定，保持角色边界。')
            .replaceAll('支持本题结论的具体依据','用户本轮只提出问题，未选择行动。');
        storyText = '<content><div class="story">正文 & 原有HTML</div></content>\\n<status>状态栏</status>\\n\\x60\\x60\\x60html\\n<div>保留正文代码块</div>\\n\\x60\\x60\\x60';
        singleParsed = parseModelOutput(answerText + '\\n' + storyText, questions);`);
    assert.equal(app.run('singleParsed.status'), 'ok');
    assert.equal(app.run('singleParsed.answers.filter(answer => answer.answer.trim()).length'), 2);
    assert.equal(app.run('singleParsed.body.trim()'), app.run('storyText'));
    assert.equal(app.run('singleParsed.formatIssues.length'), 0);
    assert.equal(app.run('singleParsed.answers[0].source'), app.run('questions[0].source'));
});

test('single and fallback injection migrate the old default, preserve custom role/depth and add no API calls', async () => {
    for (const mode of ['single', 'dual_api']) for (const customPosition of [false, true]) {
        const app = promptSourceApp();
        app.run(`editDraft.mode=${JSON.stringify(mode)};
            editDraft.injection=${customPosition ? "{position:'chat',depth:3,role:'user'}" : "{position:'before',depth:0,role:'system'}"};
            ctx().extensionSettings[STSC_MODULE]=clone(editDraft);
            captured=[];secondaryCalls=0;ctx().setExtensionPrompt=(...args)=>captured.push(args);
            callDualApiSelfCheck=async()=>{secondaryCalls++;throw new Error('TEST_FAILURE')};`);
        await app.run('sillyTavernSelfCheckInterceptor([],10000,()=>{throw new Error("unexpected abort")},"normal")');
        assert.equal(app.run('pendingRun.mode'), 'single');
        assert.equal(app.run('secondaryCalls'), mode === 'dual_api' ? 1 : 0);
        assert.equal(app.run('captured.filter(args=>args[0]==="stsc_main" && args[1]).length'), 1);
        assert.equal(app.run('captured.find(args=>args[0]==="stsc_main" && args[1])[1]'), app.run('buildSinglePrompt(questions)'));
        assert.equal(app.run('captured.find(args=>args[0]==="stsc_main" && args[1])[2]'), 1);
        assert.equal(app.run('captured.find(args=>args[0]==="stsc_main" && args[1])[3]'), customPosition ? 3 : 0);
        assert.equal(app.run('captured.find(args=>args[0]==="stsc_main" && args[1])[5]'), customPosition ? 1 : 0);
        assert.equal(app.requestBodies.length, 0);
    }
});

for (const transform of [false,true]) for (const compact of [false,true]) {
    test(`actual secondary API request omits preset metadata: strong=${transform}, compact=${compact}`, async () => {
        const app=promptSourceApp();
        app.run(`editDraft.dualApi.transformFormat=${transform};
            ctx().name1='用户本人';ctx().powerUserSettings={persona_description:'真实用户身份'};`);
        const sent=[];
        app.scope.fetch=async (_url,options)=>{
            sent.push(JSON.parse(options.body));
            return new Response(JSON.stringify({choices:[{message:{content:'<stsc_self_check><item id="q1"><answer>不得替用户行动。</answer><evidence>本轮未选择。</evidence></item><item id="q2"><answer>平静回应。</answer></item></stsc_self_check>'}}]}));
        };
        await app.run(`callDualApiSelfCheck({chat:[],questions,references:[],temporaryInstructions:[],settings:editDraft},{compact:${compact}})`);
        assert.equal(sent.length,1);
        const text=sent[0].messages.map(message=>message.content).join('\n');
        assertNoPresetSources(text);
        for(const value of ['本轮是否替用户做决定？','角色本轮应如何回应？','真实角色设定','真实用户身份','<stsc_self_check>','evidence_required="true"']) assert.ok(text.includes(value));
    });
}

test('both primary API injection formats ignore provenance while internal result sources remain available', () => {
    const app=promptSourceApp();
    for(const fn of ['buildDualApiRawInjection','buildDualApiContractInjection']) {
        const text=app.run(`${fn}(questions,parsed)`);
        assertNoPresetSources(text);
        assert.ok(text.includes('不得替用户做决定。'));
        assert.ok(text.includes('用户没有选择行动。'));
        app.run('differentSources=questions.map(question=>({...question,source:"SHOULD_NEVER_APPEAR"}))');
        assert.equal(app.run(`${fn}(differentSources,parsed)`),text);
    }
    app.run('captured=[];ctx().setExtensionPrompt=(...args)=>captured.push(args)');
    for(const strong of [false,true]) {
        app.run(`editDraft.dualApi.transformFormat=${strong};applyDualApiMainPrompt(questions,parsed,'',editDraft)`);
        assertNoPresetSources(app.run('captured.at(-1)[1]'));
        assert.equal(app.run('captured.at(-1)[5]'),strong?0:2,'system vs assistant role unchanged');
    }
    assert.equal(app.run('parsed.answers[0].source'),'通用自检预设-默认通用自检_SOURCE_GENERAL');
    assert.equal(app.run('parsed.answers[1].source'),'角色自检预设-角色自检预设_SOURCE_CHARACTER');
});

test('actual single API and dual-to-single fallback prompts both omit preset provenance', async () => {
    for(const mode of ['single','dual_api']) {
        const app=promptSourceApp();
        app.run(`editDraft.mode=${JSON.stringify(mode)};
            ctx().extensionSettings[STSC_MODULE]=clone(editDraft);
            captured=[];ctx().setExtensionPrompt=(...args)=>captured.push(args);
            callDualApiSelfCheck=async()=>{throw new Error('TEST_FAILURE')};`);
        await app.run('sillyTavernSelfCheckInterceptor([],10000,()=>{throw new Error("unexpected abort")},"normal")');
        const prompt=app.run('captured.find(args=>args[0]==="stsc_main")[1]');
        assertNoPresetSources(prompt);
        assert.ok(prompt.includes('本轮是否替用户做决定？'));
        assert.ok(prompt.includes('角色本轮应如何回应？'));
        assert.equal(app.run('pendingRun.mode'),'single');
    }
});

test('review omits provenance while UI/preset exports retain metadata without keyword-scrubbing real content', () => {
    const app=promptSourceApp();
    app.run(`reviewFixture={latest:{answers:parsed.answers},output:'上一轮真实正文'};
        reviewPrompt=buildPreviousReviewRequest(editDraft,{source:reviewFixture});`);
    assertNoPresetSources(app.run('reviewPrompt'));
    assert.ok(app.run('reviewPrompt').includes('上一轮真实正文'));
    assert.ok(app.run('reviewPrompt').includes('不得替用户做决定。'));
    app.run(`authored=[{...questions[0],text:'请解释“默认通用自检”和 <source> 是什么意思。'}];`);
    assert.ok(app.run('buildQuestionXml(authored)').includes('请解释“默认通用自检”和 &lt;source&gt; 是什么意思。'));
    assert.ok(app.run('general.name').includes('SOURCE_GENERAL'));
    assert.ok(app.run('questions[0].source').includes('SOURCE_GENERAL'));
    assert.ok(app.run('renderAnswerCard(parsed.answers[0],0)').includes('问题来源：通用自检预设-默认通用自检_SOURCE_GENERAL'));
    assert.equal(app.run('makePresetExportPayload(general).preset.name'),'默认通用自检_SOURCE_GENERAL');
});

test('settings UI renders all eight providers and manual model/connection controls', async () => {
    const app = plugin();
    app.run('renderSettingsTab()');
    await tick();
    const markup = app.html['#stsc_tab_settings'];
    for (const id of Object.keys(adapters.API_PROVIDERS)) assert.ok(markup.includes('value="' + id + '"'));
    assert.ok(markup.includes('id="stsc_dual_model_manual"'));
    assert.ok(markup.includes('id="stsc_test_api_connection"'));
    assert.equal(app.requestBodies.length, 0, 'render must not send secrets automatically');
});

test('provider selection clears secrets only in draft and does not send requests', async () => {
    const app = plugin();
    app.event('change', '#stsc_dual_provider', 'qianfan');
    assert.equal(app.run('getUiSettings().dualApi.endpoint'), adapters.API_PROVIDERS.qianfan.endpoint);
    assert.equal(app.run('getUiSettings().dualApi.apiKey'), '');
    assert.equal(app.run('getUiSettings().dualApi.model'), '');
    assert.equal(app.run('editDirty'), true);
    await tick();
    assert.equal(app.nodes.get('stsc_refresh_models').disabled, true);
    assert.equal(app.requestBodies.length, 0);
    assert.deepEqual(app.st.extensionSettings, {});
});

test('model refresh never overwrites manual IDs; selecting a model updates manual field', async () => {
    const app = plugin();
    await app.run('fetchDualApiModels()');
    assert.equal(app.run('getUiSettings().dualApi.model'), 'private-model');
    assert.equal(app.run('editDirty'), false);
    app.event('change', '#stsc_dual_model', 'listed-model');
    assert.equal(app.run('getUiSettings().dualApi.model'), 'listed-model');
    assert.equal(app.nodes.get('stsc_dual_model_manual').value, 'listed-model');
    app.event('input', '#stsc_dual_model_manual', 'another-manual-model');
    assert.equal(app.run('getUiSettings().dualApi.model'), 'another-manual-model');
});

test('endpoint/key edits invalidate connection state without automatic requests', async () => {
    const app = plugin();
    app.event('input', '#stsc_dual_endpoint', 'https://new.example/plan/v3');
    app.event('input', '#stsc_dual_api_key', 'new-key');
    await tick();
    assert.equal(app.requestBodies.length, 0);
    assert.equal(app.run('dualApiConnectionTestResult'), null);
});

test('stale model results cannot overwrite a switched provider, even when returning to same config', async () => {
    const app = plugin();
    let finish;
    app.scope.fetch = async () => new Promise(resolve => { finish = resolve; });
    const pending = app.run('fetchDualApiModels({ force: true })');
    app.run('resetDualApiModelState()');
    finish(new Response(JSON.stringify({ data: [{ id: 'STALE' }] })));
    await pending;
    assert.equal(app.run('dualApiModels.length'), 0);
    assert.equal(app.run('getUiSettings().dualApi.model'), 'private-model');
    assert.equal(app.run('dualApiModelsLoading'), false);
});

test('failed model discovery still permits manual generation', async () => {
    const app = plugin();
    app.scope.fetch = async () => new Response(JSON.stringify({ error: true }));
    await app.run('fetchDualApiModels({ force: true })');
    assert.ok(app.run('dualApiModelsError').includes('手动'));
    assert.equal(app.run('getUiSettings().dualApi.model'), 'private-model');
    app.scope.fetch = async () => new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }));
    await app.run('testDualApiConnection()');
    assert.equal(app.run('dualApiConnectionTestResult.ok'), true);
    assert.equal(app.run('pendingRun'), null);
    assert.equal(app.st.chat.length, 0);
});

test('connection test is single-flight, does not send chat, save settings or leak results after config changes', async () => {
    const app = plugin();
    let finish;
    let calls = 0;
    app.scope.fetch = async (_url, options) => {
        calls++;
        assert.deepEqual(JSON.parse(options.body).messages, [{ role: 'user', content: 'Reply with OK only.' }]);
        return new Promise(resolve => { finish = resolve; });
    };
    const pending = app.run('testDualApiConnection()');
    await app.run('testDualApiConnection()');
    assert.equal(calls, 1);
    app.event('input', '#stsc_dual_model_manual', 'different-model');
    finish(new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] })));
    await pending;
    assert.equal(app.run('dualApiConnectionTestResult'), null);
    assert.equal(app.run('dualApiConnectionTestBusy'), false);
    assert.equal(app.notices.length, 0);
    assert.deepEqual(app.st.extensionSettings, {});
});

test('self-check generation uses saved provider rather than UI draft and honors no-retry auth errors', async () => {
    const app = plugin();
    app.run(`buildDualApiMessages = () => [{ role: 'user', content: 'SELF CHECK' }];
        testSettings = clone(DEFAULT_SETTINGS);
        testSettings.dualApi = { ...testSettings.dualApi, provider: 'qianfan', endpoint: API_PROVIDERS.qianfan.endpoint, apiKey: 'PLAN_KEY', model: 'plan-model' };`);
    let calls = 0;
    app.scope.fetch = async (_url, options) => {
        calls++;
        const req = JSON.parse(options.body);
        assert.equal(req.custom_url, adapters.API_PROVIDERS.qianfan.endpoint);
        assert.equal(req.model, 'plan-model');
        return new Response(JSON.stringify({ error: { message: 'Unauthorized PLAN_KEY' } }), { status: 401 });
    };
    await assert.rejects(app.run('callDualApiSelfCheck({ settings: testSettings })'), error => !error.message.includes('PLAN_KEY'));
    assert.equal(calls, 1);
});

test('self-check transient retry stays capped and uses compact prompt on second attempt', async () => {
    const app = plugin();
    app.run(`seenCompacts = [];
        buildDualApiMessages = (_a, _b, _c, _d, _e, options) => { seenCompacts.push(options.compact); return [{ role: 'user', content: 'CHECK' }]; };
        waitForDualApiRetry = async () => {};`);
    let calls = 0;
    app.scope.fetch = async () => {
        calls++;
        return calls === 1 ? new Response(JSON.stringify({ error: { message: 'busy' } }), { status: 502 })
            : new Response(JSON.stringify({ choices: [{ message: { content: 'FINAL' } }] }));
    };
    const result = await app.run('callDualApiSelfCheck({ settings: getUiSettings() })');
    assert.equal(result.attempts, 2);
    assert.equal(result.compact, true);
    assert.equal(result.text, 'FINAL');
    assert.equal(app.run('JSON.stringify(seenCompacts)'), '[false,true]');
});

test('formal v0.4.1 greeting fence behavior is preserved and imported messages are not rewritten', async () => {
    const app = plugin();
    for (const text of ['```html\n<div>greeting</div>\n```', '```opening', 'closing```', '```both```after', 'plain']) {
        app.scope.original = text;
        assert.equal(app.run('normalizeModelXmlText(original).source'), text);
        assert.equal(app.run('parseModelOutput(original, []).body'), text);
        app.st.chat = [{ is_user: false, mes: text }];
        await app.run('handleMessageReceived(0)');
        assert.equal(app.st.chat[0].mes, text);
    }
});

const fenceCheckFixture = '<stsc_self_check><item id="q1"><answer>不替用户选择。</answer><evidence>用户没有选择行动。</evidence></item><item id="q2"><answer>保持角色边界。</answer></item></stsc_self_check>';

test('self-check normalization does not remove body-only trailing, leading or independent code fences', () => {
    const app = plugin();
    const bodies = [
        fenceCheckFixture + '\n```html\n<div>末尾代码块</div>\n```',
        fenceCheckFixture + '\n末尾反引号不是外层围栏```',
        '```xml\n<prefix>保留前面的代码块</prefix>\n```\n' + fenceCheckFixture,
        '```xml\n<prefix>第一块</prefix>\n```\n' + fenceCheckFixture + '\n```html\n<div>第二块</div>\n```',
        '```html\n<div>' + fenceCheckFixture + '</div>\n```',
        '```javascript\nconst literal = ' + JSON.stringify(fenceCheckFixture) + ';\n```',
        '```xml\n' + fenceCheckFixture,
        '````xml\n' + fenceCheckFixture + '\n```',
        '~~~xml\n' + fenceCheckFixture + '\n~~~',
    ];
    for (const original of bodies) {
        app.scope.fenceOriginal = original;
        assert.equal(app.run('normalizeModelXmlText(fenceOriginal).source'), original);
    }
});

test('only complete whole-response XML or untyped fences are unwrapped, including longer delimiters and CRLF', () => {
    const app = plugin();
    for (const [opening, closing, newline] of [
        ['```xml', '```', '\n'], ['```', '```', '\n'], ['```XML', '```', '\r\n'],
        ['```` xml', '`````', '\n'], ['```xml', '```', '\r'],
    ]) {
        app.scope.fenceOriginal = ' \n' + opening + newline + fenceCheckFixture + newline + closing + '\n ';
        assert.equal(app.run('normalizeModelXmlText(fenceOriginal).source'), fenceCheckFixture);
    }
});

test('outer four-backtick wrapper preserves an inner triple-backtick body and escaped protocol compatibility', () => {
    const app = promptSourceApp();
    const body = '<content>正文</content>\n```html\n<div>保留内部代码块</div>\n```';
    for (const escaped of [false, true]) {
        app.scope.fenceInner = fenceCheckFixture + '\n' + body;
        const inner = escaped ? app.run('escapeXml(fenceInner)') : app.scope.fenceInner;
        app.scope.fenceOriginal = '````xml\n' + inner + '\n````';
        const parsed = app.run('parseModelOutput(fenceOriginal,questions)');
        assert.equal(parsed.status, escaped ? 'recovered' : 'ok');
        assert.equal(parsed.body, body);
        assert.equal(parsed.answers.length, 2);
        assert.equal(parsed.formatIssues.length, 0);
    }
});

test('first closing fence must finish the whole message; separate XML blocks cannot become a false outer wrapper', () => {
    const app = promptSourceApp();
    const original = '```xml\n<prefix>第一块</prefix>\n```\n' + fenceCheckFixture + '\n```\n第二块\n```';
    app.scope.fenceOriginal = original;
    assert.equal(app.run('normalizeModelXmlText(fenceOriginal).source'), original);
    assert.equal(app.run('parseModelOutput(fenceOriginal,questions).body'), original.replace(fenceCheckFixture, ''));
    app.scope.fenceOriginal = '```xml\n' + fenceCheckFixture + '\n```\n围栏后的正文';
    assert.equal(app.run('normalizeModelXmlText(fenceOriginal).source'), app.scope.fenceOriginal);
});

test('single and dual reply processing preserve trailing code fences in message and swipe without touching reasoning', async () => {
    for (const mode of ['single', 'dual_api']) {
        const app = promptSourceApp();
        const body = '<content>正文</content>\n```html\n<div>末尾代码块</div>\n```';
        app.scope.fenceCheck = fenceCheckFixture;
        app.scope.fenceBody = body;
        app.run(`ctx().extensionSettings[STSC_MODULE] = clone(editDraft);
            pendingRun = {mode:${JSON.stringify(mode)},targetMessageFloor:0,questions,
                dualCheck:fenceCheck,dualParsed:parseModelOutput(fenceCheck,questions)};
            refreshMessageDom=()=>{};saveLatestResult=async latest=>{receivedLatest=latest};
            ctx().chat=[{is_user:false,mes:fenceCheck+'\\n'+fenceBody,
                swipes:[fenceCheck+'\\n'+fenceBody],swipe_id:0,extra:{reasoning:'DO_NOT_CHANGE'}}];`);
        await app.run('handleMessageReceived(0)');
        assert.equal(app.st.chat[0].mes, body);
        assert.equal(app.st.chat[0].swipes[0], body);
        assert.equal(app.st.chat[0].extra.reasoning, 'DO_NOT_CHANGE');
        assert.equal(app.run('receivedLatest.mode'), mode);
        assert.equal(app.run('pendingRun'), null);
    }
});

function instructionApp() {
    const app = plugin();
    app.run(`ctx().extensionSettings[STSC_MODULE]=clone(DEFAULT_SETTINGS);
        normalizeSettings().temporaryInstructions=[
            {id:'a',name:'第一条',content:'FIRST_CONTENT'},
            {id:'b',name:'第二条',content:'SECOND_CONTENT'},
            {id:'empty',name:'<img onerror=x>',content:'   '}
        ];beginEditSession();`);
    return app;
}

test('collapsed instructions show a compact switch with a full mode picker inside the editor', () => {
    const app = instructionApp();
    app.run('renderTemporaryTab()');
    const markup=app.html['#stsc_tab_temporary'];
    assert.equal((markup.match(/data-manager-instruction-mode/g)||[]).length,3);
    assert.ok(markup.includes('is-collapsed'));
    for(const mode of ['off','once','always']) assert.ok(markup.includes('value="'+mode+'"'));
    assert.equal((markup.match(/role="switch" data-manager-instruction-switch/g)||[]).length,3);
    assert.ok(markup.indexOf('data-manager-instruction-switch')<markup.indexOf('stsc-temp-body'));
    assert.ok(markup.indexOf('data-manager-instruction-mode')>markup.indexOf('stsc-temp-body'));
    assert.equal((markup.match(/aria-checked="false" data-activation="off"/g)||[]).length,3);
    assert.ok(markup.includes('保存后生效'));
    assert.ok(markup.includes('无需打开悬浮窗'));
    assert.ok(markup.includes('&lt;img onerror=x&gt;'));
    assert.ok(!markup.includes('<img'));
    assert.equal(app.requestBodies.length,0);
});

test('manager switches distinguish saved one-shot, persistent and inactive instructions', () => {
    const app = instructionApp();
    app.managerInstruction('a', 'once');
    app.managerInstruction('b', 'always');
    app.run('applyTheme=renderAll=refreshPluginUpdateNotice=()=>{};commitEditDraft({notify:false});beginEditSession();renderTemporaryTab()');
    const switches = () => [...app.html['#stsc_tab_temporary'].matchAll(/aria-checked="(true|false)" data-activation="(off|once|always)"/g)].map(m => m.slice(1));
    assert.deepEqual(switches(), [['true','once'], ['true','always'], ['false','off']]);
    app.run('getSelectedTemporaryInstructions({consume:true});renderTemporaryTab()');
    assert.deepEqual(switches(), [['false','off'], ['true','always'], ['false','off']]);
});

test('manager activation stays in draft, saves/reopens and never enables floating button or overwrites other content', () => {
    const app = instructionApp();
    app.run("editDraft.dualApi.model='UNSAVED_MODEL';editDraft.temporaryInstructions[0].content='EDITED_CONTENT'");
    for(const mode of ['always','once','off','always']) {
        assert.equal(app.managerInstruction('a',mode),mode);
        assert.equal(app.run("instructionActivationMode('a',editDraft)"),mode);
        assert.equal(app.run("instructionActivationMode('a',normalizeSettings())"),'off');
        assert.equal(app.run('editDraft.temporaryInstructions[0].content'),'EDITED_CONTENT');
        assert.equal(app.run('editDraft.dualApi.model'),'UNSAVED_MODEL');
    }
    assert.equal(app.run('editDirty'),true);
    assert.equal(app.run('normalizeSettings().appearance.floatingEnabled'),false);
    app.run('applyTheme=renderAll=refreshPluginUpdateNotice=()=>{};commitEditDraft({notify:false});beginEditSession()');
    assert.equal(app.run("instructionActivationMode('a',normalizeSettings())"),'always');
    assert.equal(app.run("instructionActivationMode('a',editDraft)"),'always');
    app.run('renderFloatingInstructionPage()');
    assert.ok(app.html['#stsc_floating_content'].includes('data-floating-temp-id="a" data-activation="always"'));
    assert.equal(app.run('editDirty'),false);
    assert.equal(app.requestBodies.length,0);
});

test('discard reverses manager activation and leaves saved floating state unchanged', () => {
    const app = instructionApp();
    app.run("applyInstructionActivation(normalizeSettings(),'a','always');beginEditSession();applyTheme=renderAll=()=>{}");
    app.managerInstruction('a','off');
    assert.equal(app.run("instructionActivationMode('a',editDraft)"),'off');
    app.run('discardEditDraft()');
    assert.equal(app.run("instructionActivationMode('a',editDraft)"),'always');
    assert.equal(app.run("instructionActivationMode('a',normalizeSettings())"),'always');
    assert.equal(app.run('editDirty'),false);
});

test('manager rejects empty, unknown and invalid activation without arming unusable instructions', () => {
    const app = instructionApp();
    for(const mode of ['once','always']) assert.equal(app.managerInstruction('empty',mode),'off');
    assert.equal(app.run('editDirty'),false);
    assert.equal(app.run("setDraftInstructionActivation('missing','once')"),false);
    assert.equal(app.run("setDraftInstructionActivation('a','invalid')"),false);
    assert.equal(app.run('editDraft.pendingInstructionIds.length+editDraft.persistentInstructionIds.length'),0);
    app.run("editDraft.temporaryInstructions.push({id:'new',name:'新建',content:'NEW_CONTENT'})");
    app.managerInstruction('new','once');
    assert.equal(app.run("instructionActivationMode('new',editDraft)"),'once');
    assert.equal(app.run("getSelectedTemporaryInstructions().length"),0);
});

test('saved once from manager is consumed once and does not erase unrelated unsaved once or rearm on later save', () => {
    const app = instructionApp();
    app.run('applyTheme=renderAll=refreshPluginUpdateNotice=()=>{}');
    app.managerInstruction('a','once');
    app.run('commitEditDraft({notify:false})');
    app.managerInstruction('b','once');
    assert.equal(app.run('getSelectedTemporaryInstructions({consume:true}).map(x=>x.id).join(",")'),'a');
    assert.equal(app.run("instructionActivationMode('a',normalizeSettings())"),'off');
    assert.equal(app.run("instructionActivationMode('a',editDraft)"),'off');
    assert.equal(app.run("instructionActivationMode('b',editDraft)"),'once');
    assert.equal(app.run('getSelectedTemporaryInstructions().length'),0);
    app.run('commitEditDraft({notify:false})');
    assert.equal(app.run('getSelectedTemporaryInstructions({consume:true}).map(x=>x.id).join(",")'),'b');
    assert.equal(app.run('getSelectedTemporaryInstructions({consume:true}).length'),0);
});

test('floating immediate mode updates manager draft without saving unrelated edits or losing dirty state', () => {
    const app = instructionApp();
    app.run("editDraft.temporaryInstructions[1].content='UNSAVED_CONTENT';markDirty()");
    app.managerInstruction('a','once');
    app.run("setInstructionActivation('a','always')");
    assert.equal(app.run("instructionActivationMode('a',editDraft)"),'always');
    assert.equal(app.run("instructionActivationMode('a',normalizeSettings())"),'always');
    assert.equal(app.run('editDraft.temporaryInstructions[1].content'),'UNSAVED_CONTENT');
    assert.equal(app.run('normalizeSettings().temporaryInstructions[1].content'),'SECOND_CONTENT');
    assert.equal(app.run('editDirty'),true);
    assert.ok(app.html['#stsc_tab_temporary'].includes('stsc-manager-instruction-mode stsc-instruction-mode-always'));
    assert.equal(app.requestBodies.length,0);
});

test('floating instruction cards reflect saved activation states, not an unsaved draft', () => {
    const app = plugin();
    app.run(`runtimeForFloating = clone(DEFAULT_SETTINGS);
        runtimeForFloating.temporaryInstructions = [
            { id: 'green', name: '常开指令', content: 'always content' },
            { id: 'gold', name: '单轮指令', content: 'once content' },
            { id: 'grey', name: '关闭指令', content: 'off content' }
        ];
        runtimeForFloating.persistentInstructionIds = ['green'];
        runtimeForFloating.pendingInstructionIds = ['gold'];
        editDraft.persistentInstructionIds = ['grey'];
        normalizeSettings = () => runtimeForFloating;
        renderFloatingInstructionPage();`);
    const markup = app.html['#stsc_floating_content'];
    for (const [id, mode] of [['green', 'always'], ['gold', 'once'], ['grey', 'off']]) {
        assert.ok(markup.includes('data-floating-temp-id="' + id + '" data-activation="' + mode + '"'));
        assert.ok(markup.includes('value="' + mode + '" selected'));
    }
    assert.ok(markup.includes('data-floating-instruction-mode'));
    assert.ok(markup.includes('aria-label="常开指令的启用方式"'));
});

test('floating highlight follows activation changes and clears when single-use state is consumed', () => {
    const app = plugin();
    app.run(`runtimeForFloating = clone(DEFAULT_SETTINGS);
        runtimeForFloating.temporaryInstructions = [{ id: 'item', name: '测试', content: 'content' }];
        normalizeSettings = () => runtimeForFloating;
        renderCompact = renderStatusTab = renderTemporaryTab = () => {};
        renderFloating = renderFloatingInstructionPage;`);
    for (const mode of ['always', 'once', 'off']) {
        assert.equal(app.run(`setInstructionActivation('item', '${mode}')`), true);
        assert.ok(app.html['#stsc_floating_content'].includes('data-activation="' + mode + '"'));
    }
    app.run("setInstructionActivation('item', 'once'); runtimeForFloating.pendingInstructionIds = []; renderFloatingInstructionPage();");
    assert.ok(app.html['#stsc_floating_content'].includes('data-activation="off"'));
});

test('empty floating instructions stay disabled and instruction names remain escaped', () => {
    const app = plugin();
    app.run(`runtimeForFloating = clone(DEFAULT_SETTINGS);
        runtimeForFloating.temporaryInstructions = [{ id: 'empty', name: '<img onerror=x>', content: '' }];
        normalizeSettings = () => runtimeForFloating;
        renderFloatingInstructionPage();`);
    const markup = app.html['#stsc_floating_content'];
    assert.ok(markup.includes('data-activation="off"'));
    assert.ok(/<select[^>]* disabled>/.test(markup));
    assert.ok(!markup.includes('<img onerror=x>'));
    assert.ok(markup.includes('&lt;img onerror=x&gt;'));
    assert.equal(app.run("setInstructionActivation('empty', 'always')"), false);
});

test('version/identity are formal v0.4.23; release metadata and UI stay in sync', () => {
    const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url)));
    const release = JSON.parse(readFileSync(new URL('../version.json', import.meta.url)));
    assert.equal(manifest.version, '0.4.23');
    assert.equal(release.version, manifest.version);
    assert.equal(manifest.homePage, 'https://github.com/chenxyeah/SillyTavern-Self-Check');
    const app = plugin();
    assert.equal(app.run('STSC_VERSION'), manifest.version);
    assert.deepEqual(JSON.parse(app.run('JSON.stringify(STSC_RELEASE_INFO)')), release);
    const settings = readFileSync(new URL('../settings.html', import.meta.url), 'utf8');
    assert.ok(settings.includes('>v' + manifest.version + '<'));
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    assert.ok(readme.includes('当前正式版本：`' + manifest.version + '`'));
});

test('request controls render escaped values and edit draft only without requests', () => {
    const app = plugin();
    app.event('change', '#stsc_dual_temperature', '0');
    app.event('change', '#stsc_dual_top_p', '.8');
    app.event('change', '#stsc_dual_reasoning_effort', 'low');
    app.event('input', '#stsc_dual_preamble', '</textarea><script>PRIVATE</script>');
    app.run('renderSettingsTab()');
    const markup = app.html['#stsc_tab_settings'];
    for (const id of ['temperature', 'top_p', 'reasoning_effort', 'preamble', 'reset_parameters']) {
        assert.ok(markup.includes('id="stsc_dual_' + id + '"'));
    }
    assert.ok(markup.includes('&lt;/textarea&gt;&lt;script&gt;PRIVATE&lt;/script&gt;'));
    assert.ok(!markup.includes('<script>PRIVATE'));
    assert.equal(app.run('editDraft.dualApi.temperature'), '0');
    assert.equal(app.run('editDraft.dualApi.maxTokens'), 8192);
    assert.equal(app.requestBodies.length, 0);
    assert.equal(app.run('editDirty'), true);
    assert.deepEqual(app.st.extensionSettings, {});
    app.event('change', '#stsc_dual_temperature', '9');
    assert.equal(app.run('editDraft.dualApi.temperature'), '0');
    assert.ok(app.notices.at(-1).includes('temperature'));
});

test('reset restores 8192 and omitted optional fields, preserving credentials/preamble', () => {
    const app = plugin();
    app.event('input', '#stsc_dual_preamble', 'MY PROMPT');
    app.event('change', '#stsc_dual_max_tokens', '4096');
    assert.equal(app.run('editDraft.dualApi.maxTokens'), 4096);
    app.event('change', '#stsc_dual_temperature', '.4');
    app.event('click', '#stsc_dual_reset_parameters', '');
    for (const field of ['temperature', 'topP', 'reasoningEffort']) assert.equal(app.run('editDraft.dualApi.' + field), '');
    assert.equal(app.run('editDraft.dualApi.maxTokens'), 8192);
    assert.equal(app.run('editDraft.dualApi.preamble'), 'MY PROMPT');
    assert.equal(app.run('editDraft.dualApi.apiKey'), 'TEST_SECRET');
    app.event('change', '#stsc_dual_max_tokens', '');
    assert.equal(app.run('editDraft.dualApi.maxTokens'), 8192);
});

test('saved settings normalization defaults to 8192 but preserves saved manual limits', () => {
    const app = plugin();
    app.run(`ctx().extensionSettings[STSC_MODULE] = clone(DEFAULT_SETTINGS);
        delete ctx().extensionSettings[STSC_MODULE].dualApi.maxTokens;`);
    assert.equal(app.run('normalizeSettings().dualApi.maxTokens'), 8192);
    app.run('ctx().extensionSettings[STSC_MODULE].dualApi.maxTokens = 4096');
    assert.equal(app.run('normalizeSettings().dualApi.maxTokens'), 4096);
    assert.equal(app.run('normalizeSettings().dualApi.preamble'), '');
    assert.equal(app.run('normalizeSettings().dualApi.temperature'), '');
});

test('parameter changes invalidate pending connection tests and actual probe uses selected parameters', async () => {
    const app = plugin();
    app.event('change', '#stsc_dual_temperature', '0');
    app.event('input', '#stsc_dual_preamble', 'PRIVATE PREAMBLE');
    let finish;
    app.scope.fetch = async (_url, options) => {
        const body = JSON.parse(options.body);
        assert.equal(JSON.parse(body.custom_include_body).temperature, 0);
        assert.equal(JSON.parse(body.custom_include_body).max_tokens, 8192);
        assert.ok(!options.body.includes('PRIVATE PREAMBLE'));
        return new Promise(resolve => { finish = resolve; });
    };
    const pending = app.run('testDualApiConnection()');
    app.event('change', '#stsc_dual_temperature', '.5');
    finish(new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] })));
    await pending;
    assert.equal(app.run('dualApiConnectionTestResult'), null);
    assert.equal(app.notices.length, 0);
});

test('preamble prefixes only the self-check system message, also in compact retry', () => {
    const app = plugin();
    app.run(`getDualApiCharacterContext = () => 'CHARACTER';
        buildPreviousReviewRequest = () => '';
        selectedRepairDirectives = () => [];
        selectDualApiChat = () => [{ role: 'user', content: 'CHAT' }];
        testSettings = clone(DEFAULT_SETTINGS);
        testSettings.dualApi.preamble = 'CUSTOM PREAMBLE';`);
    for (const compact of [false, true]) {
        const result = JSON.parse(app.run(`JSON.stringify(buildDualApiMessages([], [], [], [], testSettings, { compact: ${compact} }))`));
        assert.equal(result[0].role, 'system');
        assert.ok(result[0].content.startsWith('CUSTOM PREAMBLE\n\n[墨提斯之镜'));
        assert.ok(result[0].content.includes('<stsc_self_check>'));
        assert.equal(JSON.stringify(result).split('CUSTOM PREAMBLE').length, 2);
        assert.equal(result[1].content, 'CHAT');
        assert.equal(result.at(-1).role, 'user');
    }
});

test('save persists request fields while discard restores the saved settings', () => {
    const app = plugin();
    app.run('applyTheme = renderAll = clearRuntimePrompts = () => {}');
    app.event('change', '#stsc_dual_temperature', '.6');
    app.event('change', '#stsc_dual_reasoning_effort', 'low');
    app.event('input', '#stsc_dual_preamble', 'MY SAVED PROMPT');
    app.run('commitEditDraft({ notify: false })');
    assert.equal(app.run('normalizeSettings().dualApi.temperature'), '.6');
    assert.equal(app.run('normalizeSettings().dualApi.reasoningEffort'), 'low');
    assert.equal(app.run('normalizeSettings().dualApi.preamble'), 'MY SAVED PROMPT');
    assert.equal(app.run('normalizeSettings().dualApi.maxTokens'), 8192);
    app.event('input', '#stsc_dual_preamble', 'UNSAVED');
    app.run('discardEditDraft()');
    assert.equal(app.run('editDraft.dualApi.preamble'), 'MY SAVED PROMPT');
});

function referenceApp() {
    const app = plugin();
    app.run(`editDraft.references = ['a', 'b', 'c'].map(id => ({
        ...createReference(id, 'other'), id, enabled: true, scope: 'global',
        content: 'CONTENT-' + id, addToCheck: true, autoQuestion: 'QUESTION-' + id
    }));
    ctx().extensionSettings[STSC_MODULE] = clone(editDraft);
    applyTheme = clearRuntimePrompts = () => {};
    renderAll = renderReferencesTab;`);
    return app;
}

function referencePlanApp() {
    const app = referenceApp();
    app.st.characters = [{ name: '角色A', avatar: 'A.png' }, { name: '角色B', avatar: 'B.png' }, { name: '角色C', avatar: 'C.png' }];
    app.st.characterId = 0;
    app.run(`planA = createReferencePlan('A方案', ['a', 'b']);
        planB = createReferencePlan('B方案', ['b', 'c']);
        planC = createReferencePlan('C方案', ['a', 'b', 'c']);
        bindReferencePlan(planA.id);`);
    return app;
}

test('legacy libraries migrate without changing their active selection, content or order', () => {
    const app = referenceApp();
    app.run(`delete editDraft.referencePlans; delete editDraft.referencePlanBindings; delete editDraft.defaultReferencePlanId;
        editDraft.references[1].enabled = false;
        ctx().extensionSettings[STSC_MODULE] = clone(editDraft);`);
    assert.equal(app.run("getActiveReferences().map(x => x.id).join(',')"), 'a,c');
    assert.equal(app.run('normalizeSettings().referencePlans.length'), 0);
    assert.equal(app.run('normalizeSettings().defaultReferencePlanId'), '');
    assert.equal(app.run("normalizeSettings().references[1].content"), 'CONTENT-b');
});

test('reference plans support overlapping A/B/C selections and switch by stable character card identity', () => {
    const app = referencePlanApp();
    app.run('commitEditDraft({notify:false})');
    assert.equal(app.run("getActiveReferences().map(x=>x.id).join(',')"), 'a,b');
    app.st.characterId = 1;
    app.run('bindReferencePlan(planB.id); commitEditDraft({notify:false})');
    assert.equal(app.run("getActiveReferences().map(x=>x.id).join(',')"), 'b,c');
    app.st.characterId = 2;
    app.run('bindReferencePlan(planC.id); commitEditDraft({notify:false})');
    assert.equal(app.run("getActiveReferences().map(x=>x.id).join(',')"), 'a,b,c');
    app.st.characterId = 0;
    app.st.characters[0].name = '角色改名但卡未换';
    assert.equal(app.run("getActiveReferences().map(x=>x.id).join(',')"), 'a,b');
    assert.equal(app.run('normalizeSettings().references.length'), 3);
    assert.equal(app.requestBodies.length, 0);
});

test('character binding wins over default; unbound/no-character/group safely use default or legacy config', () => {
    const app = referencePlanApp();
    app.run('editDraft.defaultReferencePlanId = planB.id; commitEditDraft({notify:false})');
    assert.equal(app.run('getEffectiveReferencePlan().id'), app.run('planA.id'));
    app.st.characterId = 1;
    assert.equal(app.run('getEffectiveReferencePlan().id'), app.run('planB.id'));
    app.st.groupId = 'group1';
    assert.equal(app.run('getEffectiveReferencePlan().id'), app.run('planB.id'));
    app.st.groupId = null;
    app.st.characterId = undefined;
    assert.equal(app.run('getEffectiveReferencePlan().id'), app.run('planB.id'));
    app.run('editDraft.defaultReferencePlanId = ""; commitEditDraft({notify:false})');
    assert.equal(app.run('getEffectiveReferencePlan()'), null);
    assert.equal(app.run("getActiveReferences().map(x=>x.id).join(',')"), 'a,b,c');
});

test('empty and all-disabled bound plans mean no references, never fall back to full library', () => {
    const app = referencePlanApp();
    app.run('empty = createReferencePlan("空方案", []); bindReferencePlan(empty.id); commitEditDraft({notify:false})');
    assert.equal(app.run('getActiveReferences().length'), 0);
    app.run('bindReferencePlan(planA.id); editDraft.referencePlans.find(x=>x.id===planA.id).entries.forEach(x=>x.enabled=false); commitEditDraft({notify:false})');
    assert.equal(app.run('getActiveReferences().length'), 0);
});

test('plan enable/check/order are independent of library and other plans, shared source updates stay live', () => {
    const app = referencePlanApp();
    app.run(`editDraft.references[0].enabled = false; editDraft.references[0].scope = 'character'; editDraft.references[0].characterKey = 'character:other';
        planA.entries[1].enabled = false; planA.entries[0].addToCheck = false; commitEditDraft({notify:false});`);
    assert.equal(app.run("getActiveReferences().map(x=>x.id).join(',')"), 'a', 'explicit plan membership owns scope/enable');
    assert.equal(app.run("getActiveQuestions().filter(x=>x.id.startsWith('ref_')).length"), 0);
    assert.equal(app.run('editDraft.referencePlans.find(x=>x.id===planB.id).entries[0].enabled'), true);
    app.run(`editDraft.references[0].content = 'UPDATED'; editDraft.references[0].name = '新名称';
        editDraft.references[0].autoQuestion = '新问题'; commitEditDraft({notify:false});`);
    assert.equal(app.run('getActiveReferences()[0].content'), 'UPDATED');
    app.run('bindReferencePlan(planC.id); commitEditDraft({notify:false})');
    assert.equal(app.run('getActiveReferences()[0].name'), '新名称');
    assert.equal(app.run('getActiveReferences()[0].autoQuestion'), '新问题');
    assert.equal(app.run('Object.hasOwn(normalizeSettings().referencePlans[0].entries[0], "content")'), false);
});

test('plan ordering drives both API question lists and reference prompt order without changing library', () => {
    const app = referencePlanApp();
    app.run('renderReferencePlansDialog(planA.id)');
    app.planAction('up', 'b');
    app.planField('addToCheck', 'a', false);
    app.run('commitEditDraft({notify:false})');
    assert.equal(app.run("getActiveReferences().map(x=>x.id).join(',')"), 'b,a');
    assert.equal(app.run("normalizeSettings().references.map(x=>x.id).join(',')"), 'a,b,c');
    for (const method of ['getActiveQuestions', 'getDualApiQuestions']) {
        assert.equal(app.run(`${method}().filter(x=>x.id.startsWith('ref_')).map(x=>x.id).join(',')`), 'ref_b');
    }
    const prompt = app.run('buildDualApiReferenceContext(getActiveReferences())');
    assert.ok(prompt.indexOf('CONTENT-b') < prompt.indexOf('CONTENT-a'));
    assert.ok(!prompt.includes('CONTENT-c'));
    app.run('seenRefs=[]; setRuntimePrompt=(key, text)=>seenRefs.push(key); applyReferencePrompts(getActiveReferences())');
    assert.equal(app.run("seenRefs.join(',')"), 'stsc_ref_b,stsc_ref_a');
});

test('plan create/select/modify/bind remain draft-only until save; discard and reopen restore settings', () => {
    const app = referencePlanApp();
    assert.equal(app.run('normalizeSettings().referencePlans.length'), 0);
    assert.equal(app.run('getEffectiveReferencePlan()'), null);
    app.run('commitEditDraft({notify:false}); beginEditSession(); renderReferencePlansDialog(planB.id)');
    app.planAction('bind');
    assert.equal(app.run('getEffectiveReferencePlan().id'), app.run('planA.id'));
    app.planField('enabled', 'b', false);
    assert.equal(app.run('editDirty'), true);
    app.run('discardEditDraft(); beginEditSession()');
    assert.equal(app.run('getEffectiveReferencePlan(editDraft).id'), app.run('planA.id'));
    assert.equal(app.run('editDraft.referencePlans.find(x=>x.id===planB.id).entries[0].enabled'), true);
    app.run('bindReferencePlan(planB.id); commitEditDraft({notify:false}); beginEditSession()');
    assert.equal(app.run('getEffectiveReferencePlan().id'), app.run('planB.id'));
    assert.equal(app.run('getEffectiveReferencePlan(editDraft).id'), app.run('planB.id'));
});

test('minus removes only membership; plus de-duplicates and only adds existing references', () => {
    const app = referencePlanApp();
    const original = app.run('JSON.stringify(editDraft.references)');
    app.run('renderReferencePlansDialog(planA.id)');
    app.planAction('remove', 'a');
    assert.equal(app.run('JSON.stringify(editDraft.references)'), original);
    assert.equal(app.run('planA.entries.map(x=>x.referenceId).join(",")'), 'b');
    assert.equal(app.run('planC.entries.length'), 3);
    app.run('addReferencePlanEntries(planA, ["b","a","a","missing"])');
    assert.equal(app.run('planA.entries.map(x=>x.referenceId).join(",")'), 'b,a');
    assert.equal(app.run('JSON.stringify(editDraft.references)'), original);
});

test('deleting a plan cleans all its bindings/default without deleting any library content', () => {
    const app = referencePlanApp();
    app.st.characterId = 1;
    app.run('bindReferencePlan(planA.id); editDraft.defaultReferencePlanId=planA.id');
    const original = app.run('JSON.stringify(editDraft.references)');
    app.run('deleteReferencePlan(planA.id)');
    assert.equal(app.run('editDraft.referencePlanBindings.length'), 0);
    assert.equal(app.run('editDraft.defaultReferencePlanId'), '');
    assert.equal(app.run('editDraft.referencePlans.length'), 2);
    assert.equal(app.run('JSON.stringify(editDraft.references)'), original);
});

test('source deletion prunes stale plan entries safely; corrupted/duplicate bindings normalize deterministically', () => {
    const app = referencePlanApp();
    app.run(`editDraft.references.splice(1,1);
        editDraft.referencePlans.push(null, {...clone(planA)}, {id:'bad', name:'', entries:[null, {referenceId:'a',enabled:false}, {referenceId:'a'}, {referenceId:'missing'}]});
        editDraft.referencePlanBindings.push(null, {characterKey:'character:A.png',planId:planB.id}, {characterKey:'group:1',planId:planB.id}, {characterKey:'character:X',planId:'missing'});
        editDraft.defaultReferencePlanId='missing';
        normalizeReferencePlans(editDraft);`);
    assert.equal(app.run('editDraft.referencePlans[0].entries.map(x=>x.referenceId).join(",")'), 'a');
    assert.equal(app.run('new Set(editDraft.referencePlans.map(x=>x.id)).size'), 5);
    assert.equal(app.run('editDraft.referencePlanBindings.length'), 1);
    assert.equal(app.run('editDraft.referencePlanBindings[0].planId'), app.run('planA.id'));
    assert.equal(app.run('editDraft.referencePlans.at(-1).entries.length'), 1);
    assert.equal(app.run('editDraft.referencePlans.at(-1).entries[0].enabled'), false);
    assert.equal(app.run('editDraft.defaultReferencePlanId'), '');
});

test('plan names validate, escape markup and never become duplicated content/config exports', () => {
    const app = referencePlanApp();
    for (const name of ['', '  ', 'x'.repeat(81), 'A方案']) assert.throws(() => app.run(`createReferencePlan(${JSON.stringify(name)}, [])`));
    app.run(`special=createReferencePlan('<img src=x onerror=alert(1)>', ['a']); renderReferencePlansDialog(special.id)`);
    const html = app.html['#stsc_dialog_body'];
    assert.ok(html.includes('&lt;img'));
    assert.ok(!html.includes('<img'));
    assert.ok(!html.includes('data-reference-field="content"'));
    const payload = app.run('JSON.stringify(makeReferenceBundleExportPayload(editDraft.references))');
    assert.ok(!payload.includes('referencePlans'));
    assert.ok(!payload.includes('TEST_SECRET'));
    app.st.groupId='g';
    assert.throws(() => app.run('bindReferencePlan(special.id)'));
});

test('plan UI only lists members and picker lists only non-members; edit selection never applies a plan', () => {
    const app = referencePlanApp();
    app.run('renderReferencePlansDialog(planA.id)');
    let markup=app.html['#stsc_dialog_body'];
    assert.equal((markup.match(/data-plan-reference-id=/g)||[]).length, 2);
    assert.ok(!markup.includes('data-plan-reference-id="c"'));
    app.event('change', '#stsc_reference_plan_select', app.run('planB.id'));
    assert.equal(app.run('getEffectiveReferencePlan(editDraft).id'), app.run('planA.id'));
    app.planAction('add');
    markup=app.html['#stsc_dialog_body'];
    assert.ok(markup.includes('data-plan-pick-id="a"'));
    assert.ok(!markup.includes('data-plan-pick-id="b"'));
    assert.ok(!markup.includes('data-plan-pick-id="c"'));
});

test('reference ordering controls are visible when collapsed and disabled at list boundaries', () => {
    const app = referenceApp();
    app.run('renderReferencesTab()');
    const markup = app.html['#stsc_tab_references'];
    const cards = markup.split('data-reference-id=').slice(1);
    assert.equal(cards.length, 3);
    for (let i = 0; i < cards.length; i++) {
        const header = cards[i].split('class="stsc-reference-body"')[0];
        assert.equal(/data-action="move-reference-up"[^>]*disabled/.test(header), i === 0);
        assert.equal(/data-action="move-reference-down"[^>]*disabled/.test(header), i === 2);
        assert.ok(header.includes('aria-label="上移资料及自检问题"'));
    }
    app.run('editDraft.references.splice(1); renderReferencesTab()');
    const single = app.html['#stsc_tab_references'];
    assert.match(single, /data-action="move-reference-up"[^>]*disabled/);
    assert.match(single, /data-action="move-reference-down"[^>]*disabled/);
    app.run('editDraft.references = []; renderReferencesTab()');
    assert.ok(!app.html['#stsc_tab_references'].includes('data-action="move-reference-'));
});

test('reference reorder changes draft only, retains all fields/expanded state, saves and survives normalization', async () => {
    const app = referenceApp();
    const original = app.run('JSON.stringify(editDraft.references)');
    app.run("expandedReferenceIds.add('b')");
    await app.action('move-reference-up', 'b');
    assert.equal(app.run("editDraft.references.map(x => x.id).join(',')"), 'b,a,c');
    assert.equal(app.run("normalizeSettings().references.map(x => x.id).join(',')"), 'a,b,c');
    assert.equal(app.run("expandedReferenceIds.has('b')"), true);
    assert.equal(app.run('editDirty'), true);
    const reordered = JSON.parse(app.run('JSON.stringify(editDraft.references)'));
    assert.deepEqual(reordered, [JSON.parse(original)[1], JSON.parse(original)[0], JSON.parse(original)[2]]);
    app.run('commitEditDraft({ notify: false })');
    assert.equal(app.run("normalizeSettings().references.map(x => x.id).join(',')"), 'b,a,c');
    await app.action('move-reference-down', 'b');
    assert.equal(app.run("editDraft.references.map(x => x.id).join(',')"), 'a,b,c');
    app.run('discardEditDraft()');
    assert.equal(app.run("editDraft.references.map(x => x.id).join(',')"), 'b,a,c');
    assert.equal(app.requestBodies.length, 0);
});

test('invalid or boundary moves do not mark dirty or mutate reference data', async () => {
    const app = referenceApp();
    const before = app.run('JSON.stringify(editDraft.references)');
    for (const [action, id] of [['move-reference-up', 'a'], ['move-reference-down', 'c'], ['move-reference-up', 'missing']]) {
        await app.action(action, id);
        assert.equal(app.run('JSON.stringify(editDraft.references)'), before);
        assert.equal(app.run('editDirty'), false);
    }
});

test('single/dual self-check reference question order follows saved sorting and skips inactive entries', async () => {
    const app = referenceApp();
    await app.action('move-reference-up', 'c');
    await app.action('move-reference-up', 'c');
    app.run("editDraft.references.find(x => x.id === 'b').enabled = false; commitEditDraft({ notify: false })");
    for (const fn of ['getActiveQuestions', 'getDualApiQuestions']) {
        assert.equal(app.run(`${fn}(normalizeSettings()).filter(q => q.id.startsWith('ref_')).map(q => q.id).join(',')`), 'ref_c,ref_a');
    }
    app.run("editDraft.references.find(x => x.id === 'c').addToCheck = false; commitEditDraft({ notify: false })");
    assert.equal(app.run("getActiveQuestions().filter(q => q.id.startsWith('ref_')).map(q => q.id).join(',')"), 'ref_a');
});

test('reference bundle roundtrip preserves custom ordering', async () => {
    const app = referenceApp();
    await app.action('move-reference-down', 'a');
    const order = app.run('JSON.stringify(makeReferenceBundleExportPayload(editDraft.references))');
    app.scope.bundle = JSON.parse(order);
    const imported = app.run('validateImportedReferencePayload(bundle)');
    assert.deepEqual(Array.from(imported.references, item => item.name), ['b', 'a', 'c']);
});

function updateNoticeApp(enabled = true) {
    const app = plugin();
    app.run(`ctx().extensionSettings[STSC_MODULE] = clone(DEFAULT_SETTINGS);
        ctx().extensionSettings[STSC_MODULE].updateNotice.enabled = ${enabled};
        editDraft = clone(ctx().extensionSettings[STSC_MODULE]);
        applyTheme = renderAll = clearRuntimePrompts = () => {};`);
    return app;
}

function assertUpdateDots(app, header, menu) {
    assert.equal(app.run("shouldShowUpdateBadge('header')"), header);
    assert.equal(app.run("shouldShowUpdateBadge('menu')"), menu);
    assert.equal(app.classes.get('#stsc_version_button:has-notice'), header);
    assert.equal(app.classes.get('#stsc_extensions_menu_button:stsc-has-update'), menu);
}

test('update preference defaults on for old settings; editing checkbox stays in draft', () => {
    const app = updateNoticeApp();
    app.run('delete ctx().extensionSettings[STSC_MODULE].updateNotice.enabled');
    assert.equal(app.run('normalizeSettings().updateNotice.enabled'), true);
    app.run('renderSettingsTab()');
    assert.match(app.html['#stsc_tab_settings'], /id="stsc_update_notices_enabled"[^>]*checked/);
    app.toggleUpdateNotice(false);
    assert.equal(app.run('editDraft.updateNotice.enabled'), false);
    assert.equal(app.run('normalizeSettings().updateNotice.enabled'), true);
    assert.equal(app.run('editDirty'), true);
    assert.equal(app.requestBodies.length, 0);
});

test('update toast is one sentence, stays clickable, and never includes release notes', () => {
    for (const gitOnly of [true, false]) {
        const app = updateNoticeApp();
        app.scope.gitOnly = gitOnly;
        app.run(`let opened = false; openVersionDialog = () => { opened = true; };
            showPluginUpdateNotice(gitOnly ? '' : '9.0.0', { title: '标题', changes: ['详情一', '详情二'] }, { gitOnly });`);
        assert.equal(app.updateToasts.length, 1);
        const toast = app.updateToasts[0];
        assert.equal(toast.message, '墨提斯之镜有新版本可更新。');
        assert.equal(toast.title, '');
        toast.options.onclick();
        assert.equal(app.run('opened'), true);
    }
});

test('version page reads new and legacy notes while older toasts get no change list', async () => {
    const app = updateNoticeApp();
    assert.equal(app.run('STSC_RELEASE_INFO.changes.length'), 0);
    assert.ok(app.run('STSC_RELEASE_INFO.notes.length > 0'));
    assert.ok(app.run('STSC_RELEASE_INFO.notes.every(note => releaseChangesHtml(STSC_RELEASE_INFO).includes(escapeHtml(note)))'));
    for (const field of ['notes', 'changes']) {
        app.scope.remote = { version: '9.0.0', [field]: ['<new>', null, ' ', 1] };
        app.run('fetchRemoteJsonFromMirrors = async () => remote;');
        app.scope.result = await app.run('fetchRemoteReleaseInfo()');
        assert.equal(app.run('releaseChangesHtml(result)'), '<ul class="stsc-release-change-list"><li>&lt;new&gt;</li></ul>');
    }
});

test('enabled notices toast once per version and retain both dots after viewing/rechecking', () => {
    const app = updateNoticeApp();
    app.run("showPluginUpdateNotice('9.0.0')");
    assertUpdateDots(app, true, true);
    assert.equal(app.updateToasts.length, 1);
    app.run("markUpdateNoticeViewed('header'); markUpdateNoticeViewed('menu'); clearUpdateToast(); showPluginUpdateNotice('9.0.0')");
    assertUpdateDots(app, true, true);
    assert.equal(app.updateToasts.length, 1);
    app.run("showPluginUpdateNotice('9.0.1')");
    assert.equal(app.updateToasts.length, 2);
    assertUpdateDots(app, true, true);
});

test('silent notices acknowledge each entry independently and survive a fresh page', () => {
    const app = updateNoticeApp(false);
    app.run("showPluginUpdateNotice('9.0.0'); markUpdateNoticeViewed('menu')");
    assertUpdateDots(app, true, false);
    assert.equal(app.updateToasts.length, 0);
    const fresh = updateNoticeApp(false);
    fresh.st.extensionSettings = structuredClone(app.st.extensionSettings);
    fresh.run("editDraft = clone(normalizeSettings()); showPluginUpdateNotice('9.0.0')");
    assertUpdateDots(fresh, true, false);
    fresh.run("markUpdateNoticeViewed('header'); showPluginUpdateNotice('9.0.0')");
    assertUpdateDots(fresh, false, false);
    fresh.run("showPluginUpdateNotice('9.0.1')");
    assertUpdateDots(fresh, true, true);
    assert.equal(fresh.updateToasts.length, 0);
});

test('saving the switch clears active notification; in-flight checks respect the latest saved preference', async () => {
    const app = updateNoticeApp();
    app.run("showPluginUpdateNotice('9.0.0')");
    app.toggleUpdateNotice(false);
    assert.equal(app.clearedToasts.length, 0);
    app.run('commitEditDraft({ notify: false })');
    assert.equal(app.clearedToasts.length, 1);
    let finish;
    app.scope.fetchRemoteManifestVersion = () => new Promise(resolve => { finish = resolve; });
    app.run(`getInstalledExtensionType = async () => 'local';
        fetchOwnExtensionVersion = async () => ({ currentCommitHash: 'LOCAL', isUpToDate: false });
        fetchRemoteReleaseInfo = async () => null; addRuntimeLog = () => {};`);
    const check = app.run('checkForPluginUpdate({ force: true, userInitiated: true })');
    await tick();
    finish('9.0.1');
    await check;
    assert.equal(app.updateToasts.length, 1, 'no new automatic toast while disabled, even on manual check');
    assertUpdateDots(app, true, true);
    assert.equal(app.run('updateCheckState'), 'available', 'viewing a badge must not disable updating');
});

test('stale draft saves do not overwrite read receipts or notification deduplication metadata', () => {
    const app = updateNoticeApp(false);
    app.run("showPluginUpdateNotice('9.0.0'); markUpdateNoticeViewed('menu'); markUpdateNoticeViewed('header'); commitEditDraft({ notify: false })");
    assertUpdateDots(app, false, false);
    assert.equal(app.run('normalizeSettings().updateNotice.menuSeenVersion'), '9.0.0');
    app.toggleUpdateNotice(true);
    app.run('commitEditDraft({ notify: false })');
    assert.equal(app.updateToasts.length, 1);
    app.run("clearUpdateToast(); commitEditDraft({ notify: false }); showPluginUpdateNotice('9.0.0')");
    assert.equal(app.updateToasts.length, 1, 'saving an old draft must not re-notify same version');
    assertUpdateDots(app, true, true);
});

test('real entry handlers acknowledge only their own silent badge; manual version dialog remains available', () => {
    const app = updateNoticeApp(false);
    app.run(`opened = []; openManager = tab => opened.push(tab);
        renderUpdatesTab = () => {}; openDialog = title => opened.push(title);
        showPluginUpdateNotice('9.0.0'); openManagerFromMenu();`);
    assertUpdateDots(app, true, false);
    app.event('click', '#stsc_version_button', '');
    assertUpdateDots(app, false, false);
    assert.equal(app.run('JSON.stringify(opened)'), '["status","版本更新"]');
    assert.equal(app.updateToasts.length, 0);
});

test('no update leaves no badges; stable Git-only updates can be acknowledged without version metadata', () => {
    const app = updateNoticeApp(false);
    app.run('showPluginUpdateNotice(STSC_VERSION)');
    assertUpdateDots(app, false, false);
    app.run("showPluginUpdateNotice('', null, { gitOnly: true })");
    assertUpdateDots(app, true, true);
    app.run("markUpdateNoticeViewed('header'); markUpdateNoticeViewed('menu'); showPluginUpdateNotice('', null, { gitOnly: true })");
    assertUpdateDots(app, false, false);
    assert.equal(app.updateToasts.length, 0);
    app.run("showPluginUpdateNotice('9.0.0'); clearPluginUpdateNotice()");
    assertUpdateDots(app, false, false);
});

test('a closed older toast cannot clear a newer toast and checking before an update does not mark it read', () => {
    const app = updateNoticeApp();
    app.run("showPluginUpdateNotice('9.0.0'); showPluginUpdateNotice('9.0.1')");
    app.updateToasts[0].options.onHidden();
    assert.equal(app.run('updateToast'), app.updateToasts[1]);
    const silent = updateNoticeApp(false);
    silent.run("markUpdateNoticeViewed('header'); markUpdateNoticeViewed('menu'); showPluginUpdateNotice('9.0.0')");
    assertUpdateDots(silent, true, true);
});

test('preset picker keeps native fallback, type filtering and escaped names without Select2', () => {
    const app = plugin();
    app.run(`editDraft.presets = [
        { id: 'g', name: '通用一', kind: 'general', questions: [], enabled: true },
        { id: 'c1', name: '<img src=x>', kind: 'character', questions: [], enabled: true }
    ]; editDraft.ui.presetSection = 'character'; renderPresetsTab();`);
    let html = app.html['#stsc_tab_presets'];
    assert.ok(html.includes('id="stsc_character_preset_select"'));
    assert.ok(html.includes('aria-label="角色预设，可输入名称搜索"'));
    assert.ok(html.includes('&lt;img src=x&gt;'));
    assert.ok(!html.includes('<img src=x>'));
    assert.ok(!html.includes('<option value="g"'));
    app.run("editDraft.ui.presetSection = 'general'; renderPresetsTab()");
    html = app.html['#stsc_tab_presets'];
    assert.ok(html.includes('id="stsc_general_preset_select"'));
    assert.ok(!html.includes('<option value="c1"'));
    assert.equal(app.requestBodies.length, 0);
});

test('preset selection retains binding/activation and the existing unsaved-change guard', () => {
    const app = plugin();
    app.run(`editDraft.presets = [
        { id: 'c1', name: '同名', kind: 'character', questions: [], boundCharacterKey: '' },
        { id: 'c2', name: '同名', kind: 'character', questions: [], boundCharacterKey: '' }
    ]; editDraft.ui.presetSection = 'character'; editDraft.ui.editingCharacterPresetId = 'c1';`);
    app.event('change', '#stsc_character_preset_select', 'c2');
    assert.equal(app.run('editDraft.ui.editingCharacterPresetId'), 'c2');
    assert.equal(app.run("editDraft.presets.every(p => !p.boundCharacterKey)"), true);
    assert.equal(app.run('editDirty'), false);
    app.run('editDirty = true; openDialog = () => {}');
    app.event('change', '#stsc_character_preset_select', 'c1');
    assert.equal(app.run('editDraft.ui.editingCharacterPresetId'), 'c2');
    assert.equal(app.run('typeof pendingUnsavedAction'), 'function');
    assert.equal(app.requestBodies.length, 0);
});

test('review content filter defaults off and respects UI draft, save, discard and disabled state', () => {
    const app = plugin();
    assert.equal(app.run('normalizeSettings().dualApi.reviewContentOnly'), false);
    app.run('renderSettingsTab()');
    assert.match(app.html['#stsc_tab_settings'], /id="stsc_review_content_only"[^>]*disabled/);
    app.event('change', '#stsc_previous_review', true);
    assert.doesNotMatch(app.html['#stsc_tab_settings'], /id="stsc_review_content_only"[^>]*disabled/);
    app.event('change', '#stsc_review_content_only', true);
    assert.equal(app.run('editDirty'), true);
    assert.equal(app.run('normalizeSettings().dualApi.reviewContentOnly'), false);
    app.run('applyTheme = renderAll = clearRuntimePrompts = () => {}; commitEditDraft({ notify: false })');
    assert.equal(app.run('normalizeSettings().dualApi.reviewContentOnly'), true);
    app.event('change', '#stsc_review_content_only', false);
    app.run('discardEditDraft()');
    assert.equal(app.run('editDraft.dualApi.reviewContentOnly'), true);
    assert.equal(app.requestBodies.length, 0);
});

test('review extraction only accepts complete content blocks, preserving order and inner markup', () => {
    const app = plugin();
    const samples = [
        ['外部<content>正文\n第二行</content><status>秘密</status>', '正文\n第二行'],
        ['<CONTENT class="story">一</CONTENT>外部<content>二</content>', '一\n\n二'],
        ['<content><b>正文</b><content>内层</content>结尾</content>外部', '<b>正文</b><content>内层</content>结尾'],
        ['<content> </content>', ''], ['<content>未闭合', ''],
        ['&lt;content&gt;伪标签&lt;/content&gt;', ''],
        ['<content-extra>不是正文</content-extra>', ''],
        ['<content>完整</content><content>未闭合外部', '完整'],
        ['</content>外部<content>正文</content>', '正文'],
    ];
    for (const [input, expected] of samples) {
        assert.equal(app.run(`extractReviewContent(${JSON.stringify(input)})`), expected);
    }
});

function reviewApp() {
    const app = plugin();
    app.run(`testSettings = clone(DEFAULT_SETTINGS); testSettings.mode = 'dual_api';
        testSettings.dualApi.previousReview = true;
        testSettings.dualApi.reviewContentOnly = true;
        ctx().chatId = 'chat-a';
        ctx().chat = [
            { is_user: false, name: '角色', send_date: 'old', mes: 'OLDER_HISTORY' },
            { is_user: true, mes: '用户上一轮' },
            { is_user: false, name: '角色', send_date: 'unique-last', extra: { reasoning: 'PRIVATE_THOUGHT' },
              mes: '<think>OUTSIDE_THOUGHT</think><content>STORY_ONE</content><status>OUTSIDE_STATUS</status><content>STORY_TWO</content>' },
            { is_user: true, mes: 'USER_CURRENT' }
        ];
        ctx().chatMetadata = { [STSC_CHAT_META_KEY]: {
            mode: 'dual_api', chatId: 'chat-a', messageId: 2,
            answers: [{ question: 'QUESTION', answer: 'ANSWER', evidence: 'EVIDENCE' }]
        } };
        getDualApiCharacterContext = () => 'CHARACTER'; selectedRepairDirectives = () => [];
        outgoing = ctx().chat.map(m => ({ ...m }));`);
    return app;
}

test('review filter covers review text and duplicate history in normal and compact requests', () => {
    const app = reviewApp();
    const original = app.run('JSON.stringify(ctx().chat)');
    for (const compact of [false, true]) {
        const messages = JSON.parse(app.run(`JSON.stringify(buildDualApiMessages(outgoing, [], [], [], testSettings, { compact: ${compact} }))`));
        const payload = JSON.stringify(messages);
        for (const value of ['STORY_ONE', 'STORY_TWO', 'QUESTION', 'ANSWER', 'EVIDENCE', 'OLDER_HISTORY', 'USER_CURRENT']) assert.ok(payload.includes(value), value);
        for (const value of ['OUTSIDE_THOUGHT', 'OUTSIDE_STATUS', 'PRIVATE_THOUGHT']) assert.ok(!payload.includes(value), value);
        assert.equal(messages.find(m => m.role === 'assistant' && m.content.includes('STORY_ONE')).content, 'STORY_ONE\n\nSTORY_TWO');
    }
    assert.equal(app.run('JSON.stringify(ctx().chat)'), original, 'do not rewrite saved chat');
    assert.equal(app.run('JSON.stringify(outgoing)'), original, 'do not rewrite main API outgoing chat');
    app.run('testSettings.dualApi.reviewContentOnly = false');
    const full = app.run('JSON.stringify(buildDualApiMessages(outgoing, [], [], [], testSettings))');
    assert.ok(full.includes('OUTSIDE_STATUS'));
    assert.ok(full.includes('OUTSIDE_THOUGHT'));
});

test('review filtering matches regex-processed and deep-copied history without changing user messages', () => {
    const app = reviewApp();
    app.run(`outgoing[2].mes = '<think>REGEX_THOUGHT</think><content>PROCESSED_STORY</content><status>REGEX_STATUS</status>';
        outgoing[3].mes = ctx().chat[2].mes;`);
    for (const deepCopy of [false, true]) {
        if (deepCopy) app.run('outgoing = clone(outgoing)');
        const rows = JSON.parse(app.run('JSON.stringify(filterReviewChat(outgoing, getReviewSource(testSettings)))'));
        assert.equal(rows[2].mes, 'PROCESSED_STORY');
        assert.equal(rows[3].mes, app.st.chat[2].mes);
        assert.equal(rows[0].mes, 'OLDER_HISTORY');
    }
    app.run("outgoing[2].mes = 'TAGS_REMOVED_BY_REGEX'");
    assert.ok(!app.run('JSON.stringify(filterReviewChat(outgoing, getReviewSource(testSettings))[2])').includes('TAGS_REMOVED_BY_REGEX'));
});

test('review filter does not activate without a valid enabled same-chat dual API review', () => {
    const app = reviewApp();
    for (const setup of [
        'testSettings.dualApi.previousReview = false',
        "testSettings.dualApi.previousReview = true; ctx().chatMetadata[STSC_CHAT_META_KEY].chatId = 'other'",
        "ctx().chatMetadata[STSC_CHAT_META_KEY].chatId = 'chat-a'; ctx().chatMetadata[STSC_CHAT_META_KEY].mode = 'single'",
    ]) {
        app.run(setup);
        assert.equal(app.run('buildPreviousReviewRequest(testSettings)'), '');
        assert.ok(app.run('JSON.stringify(buildDualApiMessages(outgoing, [], [], [], testSettings))').includes('OUTSIDE_STATUS'));
    }
});

test('missing content skips review without full-text fallback, extra retry or blocking self-check', async () => {
    const app = reviewApp();
    app.run(`ctx().chat[2].mes = '<status>NO_STORY_SECRET</status>'; outgoing = ctx().chat.map(m => ({ ...m }));`);
    assert.equal(app.run('buildPreviousReviewRequest(testSettings)'), '');
    const payload = app.run('JSON.stringify(buildDualApiMessages(outgoing, [], [], [], testSettings))');
    assert.ok(!payload.includes('NO_STORY_SECRET'));
    assert.ok(!payload.includes('必须先完整输出 <stsc_previous_review>'));
    app.run(`normalizeSettings = () => testSettings;
        getActiveQuestions = getDualApiQuestions = () => [{ id: 'q1', text: '问题', requireEvidence: false }];
        getActiveReferences = getSelectedTemporaryInstructions = () => [];
        clearRuntimePrompts = applyReferencePrompts = applyTemporaryPrompt = applyDualApiMainPrompt = () => {};
        calls = 0; callDualApiSelfCheck = async () => {
            calls++;
            return { text: '<stsc_self_check><item id="q1"><answer>结论</answer></item></stsc_self_check>', attempts: 1 };
        };`);
    await app.run('sillyTavernSelfCheckInterceptor(outgoing, 10000, () => { throw new Error("must not abort"); }, "normal")');
    assert.equal(app.run('calls'), 1);
    assert.equal(app.run('pendingRun.previousReview.status'), 'content_missing');
    app.run('ctx().chatMetadata[STSC_CHAT_META_KEY].previousReview = pendingRun.previousReview; renderFloatingReviewPage()');
    assert.ok(app.html['#stsc_floating_content'].includes('本轮跳过复盘'));
    assert.ok(!app.html['#stsc_floating_content'].includes('上一轮未发现明显问题'));
});

test('dual API carries the active user persona in single/group chats, every history scope and compact retry', () => {
    const app = plugin();
    app.st.name1 = '用户甲';
    app.st.name2 = '角色乙';
    app.st.powerUserSettings = {
        persona_description: 'ACTIVE_USER_PROFILE', persona_description_position: 0,
        persona_descriptions: { other: { description: 'UNSELECTED_PROFILE' } },
    };
    const before = JSON.stringify(app.st.powerUserSettings);
    for (const groupId of [null, 'group-a']) {
        app.st.groupId = groupId;
        for (const mode of ['recent5', 'custom', 'all']) {
            app.run(`editDraft.dualApi.contextMode = '${mode}'`);
            for (const compact of [false, true]) {
                const messages = JSON.parse(app.run(`JSON.stringify(buildDualApiMessages([], [], [], [], editDraft, { compact: ${compact} }))`));
                assert.ok(messages[0].content.includes('【当前用户身份设定（User / Persona）】'));
                assert.ok(messages[0].content.includes('用户甲'));
                assert.ok(messages[0].content.includes('ACTIVE_USER_PROFILE'));
                assert.ok(!JSON.stringify(messages).includes('UNSELECTED_PROFILE'));
            }
        }
    }
    assert.equal(JSON.stringify(app.st.powerUserSettings), before, 'identity remains read-only');
});

test('persona switches and cleared descriptions are read fresh, not cached or revived from the library', () => {
    const app = plugin();
    app.st.name1 = 'FIRST_NAME';
    app.st.powerUserSettings = { persona_description: 'FIRST_PROFILE' };
    assert.ok(app.run('getDualApiUserContext()').includes('FIRST_PROFILE'));
    app.st.name1 = 'SECOND_NAME';
    app.st.powerUserSettings.persona_description = 'SECOND_PROFILE';
    const next = app.run('JSON.stringify(buildDualApiMessages([], [], [], [], editDraft))');
    assert.ok(next.includes('SECOND_NAME'));
    assert.ok(next.includes('SECOND_PROFILE'));
    assert.ok(!next.includes('FIRST_'));
    app.st.powerUserSettings.persona_description = '';
    app.st.getCharacterCardFields = () => { throw new Error('must not replace explicitly empty persona'); };
    const empty = app.run('getDualApiUserContext()');
    assert.ok(empty.includes('SECOND_NAME'));
    assert.ok(empty.includes('没有可读取'));
    assert.ok(!empty.includes('SECOND_PROFILE'));
});

test('persona opt-out is respected without consulting the fallback or macro resolver', () => {
    const app = plugin();
    app.st.name1 = 'USERNAME';
    app.st.getCharacterCardFields = app.st.substituteParams = () => { throw new Error('opt-out must not read'); };
    for (const position of [9, '9']) {
        app.st.powerUserSettings = { persona_description_position: position, persona_description: 'DO_NOT_SEND' };
        const text = app.run('JSON.stringify(buildDualApiMessages([], [], [], [], editDraft))');
        assert.ok(!text.includes('DO_NOT_SEND'));
        assert.ok(text.includes('不发送'));
    }
    for (const position of [0, 1, 2, 3, 4]) {
        app.st.powerUserSettings.persona_description_position = position;
        assert.ok(app.run('getDualApiUserContext()').includes('DO_NOT_SEND'), 'all enabled injection positions are supported');
    }
});

test('persona macros use the host substitution API once, preserving raw text on resolver failure', () => {
    const app = plugin();
    app.st.name1 = '用户甲'; app.st.name2 = '角色乙';
    app.st.powerUserSettings = { persona_description: '{{user}}认识{{char}}。' };
    let calls = 0;
    app.st.substituteParams = (text, user, char, original, group, replaceCard) => {
        calls++;
        assert.equal(replaceCard, false);
        return text.replace('{{user}}', user).replace('{{char}}', char);
    };
    assert.ok(app.run('getDualApiUserContext()').includes('用户甲认识角色乙。'));
    assert.equal(calls, 1);
    app.st.substituteParams = () => { throw new Error('unsupported macro'); };
    assert.ok(app.run('getDualApiUserContext()').includes('{{user}}认识{{char}}。'));
});

test('persona getter fallback supports missing context fields without aborting self-check', () => {
    const app = plugin();
    app.st.getCharacterCardFields = () => ({ persona: 'FALLBACK_PROFILE' });
    assert.ok(app.run('getDualApiUserContext()').includes('FALLBACK_PROFILE'));
    app.st.getCharacterCardFields = () => { throw new Error('old host'); };
    assert.ok(app.run('getDualApiUserContext()').includes('没有可读取'));
    delete app.st.getCharacterCardFields;
    assert.ok(!app.run('getDualApiUserContext()').includes('undefined'));
    app.run('SillyTavern.getContext = () => null');
    assert.ok(app.run('getDualApiUserContext()').includes('未读取到'));
});

test('long persona is full in normal requests and retains head/tail in compact retry', () => {
    const app = plugin();
    const description = 'PROFILE_START' + '字'.repeat(18000) + 'PROFILE_END';
    app.st.powerUserSettings = { persona_description: description };
    assert.ok(app.run('getDualApiUserContext()').includes(description));
    const compact = app.run('getDualApiUserContext({ compact: true })');
    assert.ok(compact.includes('PROFILE_START') && compact.includes('PROFILE_END'));
    assert.ok(compact.includes('精简重试已省略中段'));
    assert.ok(compact.length < 12300);
    assert.equal(app.st.powerUserSettings.persona_description, description);
});

test('generation sends active persona to the configured secondary API; connection test still sends no persona', async () => {
    const app = plugin();
    app.st.name1 = 'PRIVATE_USER_NAME';
    app.st.powerUserSettings = { persona_description: 'PRIVATE_USER_PROFILE' };
    const bodies = [];
    app.scope.fetch = async (_url, options) => {
        bodies.push(JSON.parse(options.body));
        return new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }));
    };
    await app.run('callDualApiSelfCheck({ chat: [], questions: [], references: [], temporaryInstructions: [], settings: editDraft })');
    assert.ok(JSON.stringify(bodies[0].messages).includes('PRIVATE_USER_PROFILE'));
    await app.run('testDualApiConnection()');
    assert.deepEqual(bodies[1].messages, [{ role: 'user', content: 'Reply with OK only.' }]);
    assert.ok(!JSON.stringify(app.notices).includes('PRIVATE_USER'));
    assert.ok(!app.run('JSON.stringify(normalizeSettings().logs)').includes('PRIVATE_USER'));
});

function profileApp() {
    const app = plugin();
    app.run(`ctx().extensionSettings[STSC_MODULE] = clone(editDraft);
        applyTheme = renderAll = clearRuntimePrompts = () => {}; beginEditSession();`);
    return app;
}

function partialDualApp({ transform = false, failureMode = 'fallback_single', retry = true } = {}) {
    const app = plugin();
    const prompts = [];
    app.st.setExtensionPrompt = (key, text) => prompts.push({key, text});
    app.st.chatMetadata = {};
    app.run(`testSettings=clone(editDraft); testSettings.mode='dual_api';
        testSettings.dualApi.transformFormat=${transform}; testSettings.dualApi.failureMode='${failureMode}';
        testSettings.dualApi.retryTransient=${retry}; normalizeSettings=()=>testSettings; editDraft=testSettings;
        testQuestions=[1,2,3,4].map(n=>({id:'saved-'+n,text:'测试题'+n,type:'open',requireEvidence:n===1}));
        getActiveQuestions=getDualApiQuestions=()=>clone(testQuestions);
        getActiveReferences=getSelectedTemporaryInstructions=()=>[];
        buildDualApiMessages=()=>[{role:'user',content:'TEST'}]; renderAll=()=>{};
        waitForDualApiRetry=async()=>{};`);
    return { ...app, prompts,
        async start() { await app.run(`sillyTavernSelfCheckInterceptor([],10000,()=>{testAborted=true},'normal')`); },
        async finish() {
            app.st.chat=[{is_user:false,mes:'<content>MAIN_BODY_UNCHANGED</content>'}];
            await app.run('handleMessageReceived(0)');
            return app.st.chatMetadata.sillytavern_self_check_latest;
        },
    };
}

const partialCheck = '<stsc_self_check><item id="q1"><answer>FIRST_ANSWER</answer></item><item id="q3"><answer>THIRD_ANSWER</answer></item></stsc_self_check>';
const emptyCheck = '<stsc_self_check></stsc_self_check>';
const responseText = text => new Response(JSON.stringify({choices:[{message:{content:text}}]}));

test('explicit answer IDs preserve holes rather than shifting later answers into missing questions', () => {
    const app = partialDualApp();
    for (const text of [partialCheck,
        '<stsc_self_check><item id="q3"><answer>THIRD_ANSWER</answer></item><item id="q1"><answer>FIRST_ANSWER</answer></item></stsc_self_check>',
        '<stsc_self_check><item index="1"><answer>FIRST_ANSWER</answer></item><item index="3"><answer>THIRD_ANSWER</answer></item></stsc_self_check>',
        '<stsc_self_check><item id="saved-1"><answer>FIRST_ANSWER</answer></item><item id="saved-3"><answer>THIRD_ANSWER</answer></item></stsc_self_check>']) {
        app.scope.partialText=text;
        const parsed=JSON.parse(app.run('JSON.stringify(parseModelOutput(partialText,testQuestions))'));
        assert.deepEqual(parsed.answers.map(row=>row.answer), ['FIRST_ANSWER','','THIRD_ANSWER','']);
        assert.deepEqual(parsed.answers.map(row=>row.id), ['saved-1','saved-2','saved-3','saved-4']);
    }
    app.scope.partialText='<stsc_self_check><item id="q3"><answer>ONLY_THIRD</answer></item></stsc_self_check>';
    assert.equal(app.run('parseModelOutput(partialText,testQuestions).answers[0].answer'), '');
    assert.equal(app.run('parseModelOutput(partialText,testQuestions).answers[2].answer'), 'ONLY_THIRD');
});

test('partial dual results stay dual and persist all question slots for both injection and failure modes', async () => {
    for (const transform of [false,true]) for (const failureMode of ['fallback_single','stop']) for (const retry of [false,true]) {
        const app=partialDualApp({transform,failureMode,retry});
        let calls=0;
        app.scope.fetch=async()=>{calls++;return responseText(partialCheck)};
        await app.start();
        assert.equal(calls,1,'missing questions or evidence must not trigger a paid retry');
        assert.equal(app.run('typeof testAborted'), 'undefined');
        assert.equal(app.run('pendingRun.mode'), 'dual_api');
        assert.equal(app.run('pendingRun.dualParsed.status'), 'dual_partial');
        assert.equal(app.notices.length,0,'no failure/fallback popup for accepted partial answers');
        const injection=app.prompts.find(row=>row.key==='stsc_dual_main'&&row.text)?.text;
        assert.ok(injection?.includes('FIRST_ANSWER')); assert.ok(injection?.includes('THIRD_ANSWER'));
        assert.ok(!injection.includes('该题AI未作出回答')); assert.ok(!injection.includes('AI未提供该题依据'));
        assert.ok(!injection.includes('测试题2')); assert.ok(!injection.includes('测试题4'));
        assert.ok(!app.prompts.some(row=>row.key==='stsc_main'&&row.text));
        const result=await app.finish();
        assert.equal(result.mode,'dual_api'); assert.equal(result.status,'dual_partial');
        assert.equal(result.answeredCount,2); assert.equal(result.expectedCount,4);
        assert.deepEqual(Array.from(result.answers,row=>row.answer), ['FIRST_ANSWER','','THIRD_ANSWER','']);
        assert.equal(result.answers[0].evidence,'');
        assert.equal(app.st.chat[0].mes,'<content>MAIN_BODY_UNCHANGED</content>');
        app.run('renderStatusTab(); renderFloatingCheckPage()');
        for (const selector of ['#stsc_tab_status','#stsc_floating_content']) {
            assert.ok(app.html[selector].includes('该题AI未作出回答'));
            assert.ok(app.html[selector].includes('AI未提供该题依据'));
            assert.ok(app.html[selector].includes('THIRD_ANSWER'));
        }
        assert.equal(app.run('statusText(getLatestResult().status)'), '双API自检部分完成');
        assert.equal(app.run('latestHasUnreadIssue()'),true);
        await app.run('markLatestIssueViewed()');
        assert.equal(app.run('latestHasUnreadIssue()'),false);
        const logs=app.run('testSettings.logs');
        assert.equal(logs.at(-1).level,'warning');
        assert.ok(!logs.some(log=>log.stage==='自检API'));
        assert.ok(logs.at(-1).handling.includes('没有因缺项回退单API'));
    }
});

test('all questions answered but missing required evidence still displays answers without fallback', async () => {
    const app=partialDualApp({failureMode:'stop'});
    app.scope.fetch=async()=>responseText('<stsc_self_check>'+[1,2,3,4].map(n=>`<item id="q${n}"><answer>ANSWER_${n}</answer></item>`).join('')+'</stsc_self_check>');
    await app.start();
    const result=await app.finish();
    assert.equal(result.mode,'dual_api'); assert.equal(result.status,'dual_partial');
    assert.equal(result.answeredCount,4); assert.equal(result.answers[0].evidence,'');
    assert.ok(result.formatIssues.some(issue=>issue.includes('依据')));
});

test('complete dual check remains a normal success and does not show partial warnings', async () => {
    const app=partialDualApp();
    app.scope.fetch=async()=>responseText('<stsc_self_check>'+[1,2,3,4].map(n=>`<item id="q${n}"><answer>ANSWER_${n}</answer><evidence>BASIS_${n}</evidence></item>`).join('')+'</stsc_self_check>');
    await app.start();
    const result=await app.finish();
    assert.equal(result.mode,'dual_api'); assert.equal(result.status,'dual_ok');
    assert.equal(result.answeredCount,4); assert.equal(app.run('latestHasUnreadIssue()'),false);
    assert.equal(app.run('testSettings.logs.at(-1).level'),'info');
});

test('duplicate known IDs never fill an unanswered question and anonymous legacy items still recover by position', () => {
    const app=partialDualApp();
    app.scope.checkText='<stsc_self_check><item id="q1"><answer>FIRST</answer></item><item id="q1"><answer>DUPLICATE</answer></item><item id="q3" index="2"><answer>THIRD</answer></item></stsc_self_check>';
    assert.equal(app.run('parseModelOutput(checkText,testQuestions).answers[1].answer'),'');
    assert.equal(app.run('parseModelOutput(checkText,testQuestions).answers[2].answer'),'THIRD');
    app.scope.checkText='<stsc_self_check><item><answer>ANONYMOUS_FIRST</answer></item><item><answer>ANONYMOUS_SECOND</answer></item></stsc_self_check>';
    assert.equal(app.run('parseModelOutput(checkText,testQuestions).answers[0].answer'),'ANONYMOUS_FIRST');
    assert.equal(app.run('parseModelOutput(checkText,testQuestions).answers[1].answer'),'ANONYMOUS_SECOND');
});

test('partial-result acceptance does not bypass provider authentication errors', async () => {
    const app=partialDualApp({failureMode:'stop'});
    let calls=0;
    app.scope.fetch=async()=>{calls++;return new Response('{}',{status:401})};
    await app.start();
    assert.equal(calls,1); assert.equal(app.run('pendingRun'),null); assert.equal(app.run('testAborted'),true);
    assert.ok(!app.prompts.some(row=>row.key==='stsc_dual_main'&&row.text));
});

test('finished SSE can return a partial dual check without triggering recovery', async () => {
    const app=partialDualApp();
    let calls=0;
    app.scope.fetch=async()=>{calls++;return new Response('data: '+JSON.stringify({choices:[{delta:{content:partialCheck},finish_reason:'stop'}]})+'\n\n')};
    await app.start();
    assert.equal(calls,1); assert.equal(app.run('pendingRun.dualParsed.status'),'dual_partial');
});

test('zero usable answers still respects the configured fallback or stop instead of claiming partial success', async () => {
    for (const failureMode of ['fallback_single','stop']) for (const retry of [false,true]) {
        const app=partialDualApp({failureMode,retry});
        let calls=0;
        app.scope.fetch=async()=>{calls++;return responseText(emptyCheck)};
        await app.start();
        assert.equal(calls,retry?2:1);
        if (failureMode==='fallback_single') {
            assert.equal(app.run('pendingRun.mode'),'single');
            assert.ok(app.prompts.some(row=>row.key==='stsc_main'&&row.text));
        } else {
            assert.equal(app.run('pendingRun'),null); assert.equal(app.run('testAborted'),true);
        }
        assert.ok(!app.prompts.some(row=>row.key==='stsc_dual_main'&&row.text));
    }
});

test('tagless text and evidence-only blocks do not count as usable answers', async () => {
    for (const text of ['没有自检标签的文本','<stsc_self_check><item id="q1"><evidence>ONLY_EVIDENCE</evidence></item></stsc_self_check>']) {
        const app=partialDualApp({retry:false});
        app.scope.fetch=async()=>responseText(text);
        await app.start();
        assert.equal(app.run('pendingRun.mode'),'single');
    }
});

test('empty first response can recover partial answers without a third attempt', async () => {
    const app=partialDualApp();
    let calls=0;
    app.scope.fetch=async()=>responseText(++calls===1?emptyCheck:partialCheck);
    await app.start();
    assert.equal(calls,2); assert.equal(app.run('pendingRun.mode'),'dual_api');
    assert.equal(app.run('pendingRun.dualParsed.status'),'dual_partial');
});

test('optional review recovery keeps the first partial answers even if retry contains fewer answers', async () => {
    const app=partialDualApp();
    app.run('testSettings.dualApi.previousReview=true; getReviewSource=()=>({output:"PREVIOUS_BODY"})');
    let calls=0;
    app.scope.fetch=async()=>responseText(++calls===1?partialCheck:'<stsc_previous_review><status>ok</status></stsc_previous_review>'+emptyCheck);
    await app.start();
    assert.equal(calls,2); assert.equal(app.run('pendingRun.mode'),'dual_api');
    assert.equal(app.run('pendingRun.dualParsed.answers[0].answer'),'FIRST_ANSWER');
    assert.equal(app.run('pendingRun.dualParsed.answers[2].answer'),'THIRD_ANSWER');
    assert.equal(app.run('pendingRun.previousReview.status'),'ok');
});

test('failed optional review recovery never discards already available partial answers', async () => {
    const app=partialDualApp({failureMode:'stop'});
    app.run('testSettings.dualApi.previousReview=true; getReviewSource=()=>({output:"PREVIOUS_BODY"})');
    let calls=0;
    app.scope.fetch=async()=>++calls===1?responseText(partialCheck):new Response('{}',{status:502});
    await app.start();
    assert.equal(calls,2); assert.equal(app.run('pendingRun.mode'),'dual_api');
    assert.equal(app.run('pendingRun.dualParsed.status'),'dual_partial');
    assert.equal(app.run('pendingRun.previousReview.status'),'missing');
    assert.equal(app.run('typeof testAborted'),'undefined');
});

test('API profile migration preserves old connection once and survives a new editing session', () => {
    const app = profileApp();
    const id = app.run('editDraft.activeApiProfileId');
    assert.ok(id);
    assert.equal(app.run('editDraft.apiProfiles.length'), 1);
    assert.equal(app.run('editDraft.apiProfiles[0].name'), '原有API配置');
    assert.equal(app.run('editDraft.apiProfiles[0].config.apiKey'), 'TEST_SECRET');
    app.run('normalizeSettings(); normalizeSettings(); beginEditSession()');
    assert.equal(app.run('editDraft.activeApiProfileId'), id);
    assert.equal(app.run('editDraft.apiProfiles.length'), 1);
    assert.equal(app.requestBodies.length, 0);
});

test('API profiles restore independent same-provider keys, models and parameters while global options stay put', () => {
    const app = profileApp();
    app.run(`firstId = editDraft.activeApiProfileId;
        editDraft.dualApi.apiKey = 'KEY_B'; editDraft.dualApi.endpoint = 'https://b.example/v1';
        editDraft.dualApi.model = 'model-b'; editDraft.dualApi.temperature = '0'; editDraft.dualApi.maxTokens = 4096;
        secondId = createApiProfile('备用').id;
        editDraft.dualApi.contextMode = 'all'; editDraft.dualApi.previousReview = true;
        switchApiProfile(firstId);`);
    assert.equal(app.run('editDraft.dualApi.apiKey'), 'TEST_SECRET', 'save-as-new must not overwrite original key');
    assert.equal(app.run('editDraft.dualApi.model'), 'private-model');
    app.run(`editDraft.dualApi.apiKey = 'UPDATED_A'; switchApiProfile(secondId)`);
    assert.equal(app.run('editDraft.dualApi.apiKey'), 'KEY_B');
    assert.equal(app.run('editDraft.dualApi.endpoint'), 'https://b.example/v1');
    assert.equal(app.run('editDraft.dualApi.temperature'), '0');
    assert.equal(app.run('editDraft.dualApi.maxTokens'), 4096);
    assert.equal(app.run('editDraft.dualApi.contextMode'), 'all');
    assert.equal(app.run('editDraft.dualApi.previousReview'), true);
    app.run('switchApiProfile(firstId); commitEditDraft({ notify: false }); beginEditSession(); switchApiProfile(secondId); switchApiProfile(firstId)');
    assert.equal(app.run('editDraft.dualApi.apiKey'), 'UPDATED_A');
    assert.equal(app.run('editDraft.apiProfiles.length'), 2);
    assert.equal(app.requestBodies.length, 0);
});

test('profile switch remains draft-only, discards safely and saves current edits even without switching', () => {
    const app = profileApp();
    app.run(`editDraft.dualApi.apiKey = 'UNSAVED'; createApiProfile('临时'); markDirty();`);
    assert.equal(app.run('normalizeSettings().dualApi.apiKey'), 'TEST_SECRET');
    app.run('discardEditDraft()');
    assert.equal(app.run('editDraft.apiProfiles.length'), 1);
    assert.equal(app.run('editDraft.dualApi.apiKey'), 'TEST_SECRET');
    app.event('input', '#stsc_dual_api_key', 'ROTATED');
    app.run('commitEditDraft({ notify: false }); beginEditSession()');
    assert.equal(app.run('editDraft.apiProfiles[0].config.apiKey'), 'ROTATED');
    assert.equal(app.run('editDraft.dualApi.apiKey'), 'ROTATED');
});

test('changing supplier protects the saved old key and selecting a profile resets connection/model state', () => {
    const app = profileApp();
    const id = app.run('editDraft.activeApiProfileId');
    app.event('input', '#stsc_dual_api_key', 'ORIGINAL_KEY');
    app.event('change', '#stsc_dual_provider', 'deepseek');
    assert.equal(app.run('editDraft.activeApiProfileId'), '');
    assert.equal(app.run('editDraft.dualApi.apiKey'), '');
    assert.equal(app.run('editDraft.apiProfiles[0].config.apiKey'), 'ORIGINAL_KEY');
    app.event('input', '#stsc_dual_api_key', 'NEW_SUPPLIER_KEY');
    app.run(`createApiProfile('新供应商'); dualApiModels = ['STALE']; dualApiModelsError = 'old error';
        dualApiConnectionTestResult = { ok: true };`);
    app.event('change', '#stsc_api_profile_select', id);
    assert.equal(app.run('editDraft.dualApi.provider'), 'custom');
    assert.equal(app.run('editDraft.dualApi.apiKey'), 'ORIGINAL_KEY');
    assert.equal(app.run('dualApiModels.length'), 0);
    assert.equal(app.run('dualApiConnectionTestResult'), null);
    assert.equal(app.run('editDirty'), true);
    assert.equal(app.requestBodies.length, 0);
});

test('API profile controls create and rename escaped names without displaying keys or accepting duplicates', async () => {
    const app = profileApp();
    app.nodes.get('stsc_api_profile_name').value = '<img src=x>';
    await app.action('create-api-profile');
    assert.equal(app.run('editDraft.apiProfiles.length'), 2);
    app.run('renderSettingsTab()');
    const markup = app.html['#stsc_tab_settings'];
    assert.ok(markup.includes('&lt;img src=x&gt;'));
    assert.ok(!markup.includes('<img src=x>'));
    assert.ok(!markup.slice(markup.indexOf('stsc-api-profiles'), markup.indexOf('for="stsc_dual_provider"')).includes('TEST_SECRET'));
    await app.action('create-api-profile');
    assert.equal(app.run('editDraft.apiProfiles.length'), 2, 'duplicate rejected');
    app.nodes.get('stsc_api_profile_name').value = '新名字';
    await app.action('rename-api-profile');
    assert.equal(app.run('editDraft.apiProfiles[1].name'), '新名字');
    app.nodes.get('stsc_api_profile_name').value = '';
    await app.action('rename-api-profile');
    assert.equal(app.run('editDraft.apiProfiles[1].name'), '新名字');
    assert.ok(!JSON.stringify(app.notices).includes('TEST_SECRET'));
});

test('API profile deletion requires confirmation and supports cancel/discard, fallback and clearing the last key', async () => {
    const app = profileApp();
    app.run(`createApiProfile('备用'); commitEditDraft({ notify: false })`);
    await app.action('delete-api-profile');
    assert.equal(app.run('editDraft.apiProfiles.length'), 2);
    app.run('closeDialog()');
    assert.equal(app.run('editDraft.apiProfiles.length'), 2);
    await app.action('delete-api-profile');
    app.run('pendingDeleteRequest(); closeDialog()');
    assert.equal(app.run('editDraft.apiProfiles.length'), 1);
    assert.equal(app.run('editDraft.activeApiProfileId'), app.run('editDraft.apiProfiles[0].id'));
    app.run('discardEditDraft()');
    assert.equal(app.run('editDraft.apiProfiles.length'), 2);
    app.run('deleteApiProfile(editDraft.activeApiProfileId); deleteApiProfile(editDraft.activeApiProfileId); commitEditDraft({ notify: false })');
    assert.equal(app.run('normalizeSettings().apiProfiles.length'), 0, 'migration must not resurrect deleted profile');
    assert.equal(app.run('normalizeSettings().dualApi.apiKey'), '');
    assert.equal(app.run('normalizeSettings().dualApi.endpoint'), '');
});

test('API profiles normalize malformed storage without collecting unrelated settings or cross-profile keys', () => {
    const app = profileApp();
    app.run(`editDraft.apiProfiles = [null, {id:'invalid', config:null},
        {id:'same', name:'A', config:{...editDraft.dualApi, unknown:'MUST_DROP', references:['PRIVATE']}},
        {id:'same', name:'B', config:{apiKey:'B_KEY', provider:'not-a-vendor'}}];
        editDraft.activeApiProfileId = 'missing'; normalizeApiProfiles(editDraft);`);
    assert.equal(app.run('editDraft.apiProfiles.length'), 2);
    assert.equal(app.run('new Set(editDraft.apiProfiles.map(p => p.id)).size'), 2);
    assert.equal(app.run('editDraft.activeApiProfileId'), '');
    const profiles = app.run('JSON.stringify(editDraft.apiProfiles)');
    assert.ok(!profiles.includes('MUST_DROP') && !profiles.includes('PRIVATE'));
    assert.equal(app.run('editDraft.apiProfiles[1].config.apiKey'), 'B_KEY');
    assert.equal(app.run('editDraft.apiProfiles[1].config.provider'), 'custom');
    assert.equal(app.run('switchApiProfile("missing")'), false);
});

test('saved profile generation uses the matching endpoint/key while unsaved switches do not alter runtime', async () => {
    const app = profileApp();
    app.run(`firstId = editDraft.activeApiProfileId;
        editDraft.dualApi.apiKey = 'SECOND_KEY'; editDraft.dualApi.endpoint = 'https://second.example/v1';
        secondId = createApiProfile('第二套').id; markDirty();`);
    const bodies = [];
    app.scope.fetch = async (_url, options) => {
        bodies.push(JSON.parse(options.body));
        return new Response(JSON.stringify({choices:[{message:{content:'OK'}}]}));
    };
    const generate = () => app.run('callDualApiSelfCheck({chat:[],questions:[],references:[],temporaryInstructions:[],settings:normalizeSettings()})');
    await generate();
    app.run('commitEditDraft({ notify: false })');
    await generate();
    app.run('switchApiProfile(firstId); commitEditDraft({ notify: false })');
    await generate();
    assert.deepEqual(bodies.map(b => b.custom_url), ['https://custom.example/v1', 'https://second.example/v1', 'https://custom.example/v1']);
    assert.deepEqual(bodies.map(b => JSON.parse(b.custom_include_headers).Authorization), ['Bearer TEST_SECRET', 'Bearer SECOND_KEY', 'Bearer TEST_SECRET']);
    assert.ok(!app.run('JSON.stringify(normalizeSettings().logs)').includes('SECOND_KEY'));
    const exported = app.run('JSON.stringify(makeReferenceBundleExportPayload([]))');
    assert.ok(!exported.includes('TEST_SECRET') && !exported.includes('SECOND_KEY'));
});

test('streaming defaults on, can be disabled, and persists separately in saved API profiles', () => {
    const app = profileApp();
    assert.equal(app.run('normalizeSettings().dualApi.stream'), true);
    app.run('firstId = editDraft.activeApiProfileId; renderSettingsTab()');
    assert.match(app.html['#stsc_tab_settings'], /id="stsc_dual_stream"[^>]*checked/);
    app.event('change', '#stsc_dual_stream', false);
    app.run(`secondId = createApiProfile('非流式接口').id; commitEditDraft({notify:false}); beginEditSession();`);
    assert.equal(app.run('editDraft.dualApi.stream'), false);
    app.run('switchApiProfile(firstId)');
    assert.equal(app.run('editDraft.dualApi.stream'), true);
    app.run('switchApiProfile(secondId)');
    assert.equal(app.run('editDraft.dualApi.stream'), false);
    app.event('change', '#stsc_dual_stream', true);
    app.run('discardEditDraft()');
    assert.equal(app.run('editDraft.dualApi.stream'), false);
});

function timedStreamApp() {
    const app = plugin();
    app.run(`editDraft.dualApi.timeoutSeconds = 60; editDraft.dualApi.retryTransient = false;
        buildDualApiMessages = () => [{role:'user',content:'TEST'}];`);
    let now = 0, next = 0;
    app.scope.Date = class extends Date { static now() { return now; } };
    const timers = new Map();
    const pageListeners = new Map();
    app.scope.document.visibilityState = 'visible';
    app.scope.document.addEventListener = (type, fn) => { pageListeners.set(type, fn); };
    app.scope.document.removeEventListener = (type, fn) => { if (pageListeners.get(type) === fn) pageListeners.delete(type); };
    app.scope.setTimeout = (fn, delay) => { const id = ++next; timers.set(id, { at: now + delay, fn }); return id; };
    app.scope.clearTimeout = id => timers.delete(id);
    let controller, cancelled = false;
    app.scope.fetch = async () => new Response(new ReadableStream({ start(c) { controller = c; }, cancel() { cancelled = true; } }));
    const advance = async milliseconds => {
        const target = now + milliseconds;
        while (true) {
            const earliest = [...timers].filter(([,timer]) => timer.at <= target).sort((a,b) => a[1].at-b[1].at)[0];
            if (!earliest) break;
            now = earliest[1].at; timers.delete(earliest[0]); earliest[1].fn(); await tick();
        }
        now = target; await tick();
    };
    return { app, advance, timers, pageListeners,
        visible(value) { app.scope.document.visibilityState = value ? 'visible' : 'hidden'; pageListeners.get('visibilitychange')?.(); },
        fail: () => controller.error(new TypeError('TEST_NETWORK_FAILURE')),
        close: () => controller.close(),
        send: data => controller.enqueue(new TextEncoder().encode(data)),
        cancelled: () => cancelled,
    };
}

test('secondary timeout normalization preserves old values, accepts slow-model values and bounds invalid input', () => {
    const app = plugin();
    for (const [value, expected] of [[60,60],[150,150],[300,300],[600,600],[900,900],['600',600],[600.4,600],[0,60],[9001,900],['',150],[null,150],[undefined,150],['bad',150],[Infinity,150]]) {
        app.scope.testTimeoutValue = value;
        assert.equal(app.run('normalizeDualApiTimeout(testTimeoutValue)'), expected);
        app.run('ctx().extensionSettings[STSC_MODULE] = clone(editDraft); ctx().extensionSettings[STSC_MODULE].dualApi.timeoutSeconds = testTimeoutValue');
        assert.equal(app.run('normalizeSettings().dualApi.timeoutSeconds'), expected);
    }
});

test('wait time UI, save/reopen and per-API profile switching keep values above the old cap', () => {
    const app = profileApp();
    app.run('firstId=editDraft.activeApiProfileId');
    app.event('change', '#stsc_dual_timeout_seconds', '600');
    app.run('commitEditDraft({notify:false}); beginEditSession(); renderSettingsTab()');
    assert.equal(app.run('editDraft.dualApi.timeoutSeconds'), 600);
    assert.ok(app.html['#stsc_tab_settings'].includes('max="900"'));
    app.run('editDraft.dualApi.timeoutSeconds=900; secondId=createApiProfile("慢模型").id; switchApiProfile(firstId)');
    assert.equal(app.run('editDraft.dualApi.timeoutSeconds'), 600);
    app.run('commitEditDraft({notify:false}); beginEditSession(); switchApiProfile(secondId)');
    assert.equal(app.run('editDraft.dualApi.timeoutSeconds'), 900);
    app.event('change', '#stsc_dual_timeout_seconds', '7000');
    assert.equal(app.run('editDraft.dualApi.timeoutSeconds'), 900);
    app.run('discardEditDraft()');
    assert.equal(app.run('editDraft.dualApi.timeoutSeconds'), 600);
    assert.equal(app.requestBodies.length, 0);
});

test('connection probe uses the saved larger wait while sending only its short test message', async () => {
    const app = plugin();
    app.run('editDraft.dualApi.timeoutSeconds=600');
    const delays = [], cleared = [];
    app.scope.setTimeout = (_fn, delay) => { delays.push(delay); return delays.length; };
    app.scope.clearTimeout = id => cleared.push(id);
    app.scope.fetch = async (_url, options) => {
        assert.deepEqual(JSON.parse(options.body).messages, [{role:'user',content:'Reply with OK only.'}]);
        return new Response(JSON.stringify({choices:[{message:{content:'OK'}}]}));
    };
    await app.run('testDualApiConnection()');
    assert.equal(delays[0], 600000); assert.ok(cleared.includes(1));
    assert.equal(app.run('dualApiConnectionTestResult.ok'), true);
});

test('streaming first attempt can wait past sixty seconds when configured for longer', async () => {
    const t = timedStreamApp();
    t.app.run('editDraft.dualApi.timeoutSeconds=300');
    const pending = t.app.run('callDualApiSelfCheck({settings:getUiSettings()})');
    await tick(); await t.advance(65000);
    assert.equal(t.cancelled(), false);
    t.send('data: {"choices":[{"delta":{"content":"SLOW_OK"},"finish_reason":"stop"}]}\n\n');
    assert.equal((await pending).text, 'SLOW_OK'); assert.equal(t.timers.size, 0);
});

test('transient-error retry uses the same configured wait instead of a hidden sixty second cap', async () => {
    const t = timedStreamApp();
    t.app.run('editDraft.dualApi.timeoutSeconds=600; editDraft.dualApi.retryTransient=true; waitForDualApiRetry=async()=>{}');
    const fetch = t.app.scope.fetch;
    let calls = 0;
    t.app.scope.fetch = (...args) => ++calls === 1 ? Promise.resolve(new Response('{}', {status:502})) : fetch(...args);
    const pending = t.app.run('callDualApiSelfCheck({settings:getUiSettings()})');
    await tick(); await t.advance(65000);
    assert.equal(calls, 2); assert.equal(t.cancelled(), false);
    t.send('data: {"choices":[{"delta":{"content":"SLOW_RETRY_OK"},"finish_reason":"stop"}]}\n\n');
    const result = await pending;
    assert.equal(result.text, 'SLOW_RETRY_OK'); assert.equal(result.compact, true);
    assert.equal(result.attempts, 2); assert.equal(t.timers.size, 0);
});

test('nonstreaming retry also honors the full configured wait', async () => {
    const t = timedStreamApp();
    t.app.run('editDraft.dualApi.stream=false; editDraft.dualApi.timeoutSeconds=300; editDraft.dualApi.retryTransient=true; waitForDualApiRetry=async()=>{}');
    const fetch = t.app.scope.fetch;
    let calls = 0;
    t.app.scope.fetch = (...args) => ++calls === 1 ? Promise.resolve(new Response('{}', {status:502})) : fetch(...args);
    const pending = t.app.run('callDualApiSelfCheck({settings:getUiSettings()})');
    await tick(); await t.advance(65000);
    t.send(JSON.stringify({choices:[{message:{content:'NONSTREAM_RETRY_OK'}}]})); t.close();
    assert.equal((await pending).text, 'NONSTREAM_RETRY_OK');
    assert.equal(calls, 2); assert.equal(t.timers.size, 0);
});

test('format repair through the actual interceptor keeps the saved timeout, not a separate sixty seconds', async () => {
    const t = timedStreamApp();
    t.app.run(`editDraft.dualApi.timeoutSeconds=600; editDraft.dualApi.retryTransient=true;
        testSettings=clone(editDraft); normalizeSettings=()=>testSettings;
        getActiveQuestions=getDualApiQuestions=()=>[{id:'q1',text:'问题',requireEvidence:false}];
        getActiveReferences=getSelectedTemporaryInstructions=()=>[];
        clearRuntimePrompts=applyReferencePrompts=applyTemporaryPrompt=()=>{};
        injected=false; applyDualApiMainPrompt=()=>{injected=true};`);
    const fetch = t.app.scope.fetch;
    let calls = 0;
    t.app.scope.fetch = (...args) => ++calls === 1
        ? Promise.resolve(new Response(JSON.stringify({choices:[{message:{content:'<stsc_self_check></stsc_self_check>'}}]}))) : fetch(...args);
    const pending = t.app.run('sillyTavernSelfCheckInterceptor([],10000,()=>{throw new Error("must not abort")},"normal")');
    await tick(); await t.advance(65000);
    assert.equal(calls, 2); assert.equal(t.cancelled(), false); assert.equal(t.app.run('injected'), false);
    const text = '<stsc_self_check><item id="q1"><answer>结论</answer></item></stsc_self_check>';
    t.send('data: '+JSON.stringify({choices:[{delta:{content:text},finish_reason:'stop'}]})+'\n\n');
    await pending;
    assert.equal(t.app.run('injected'), true); assert.equal(calls, 2); assert.equal(t.timers.size, 0);
});

test('slow failed requests still time out at the configured value and never retry more than once', async () => {
    const t = timedStreamApp();
    t.app.run('editDraft.dualApi.timeoutSeconds=300; editDraft.dualApi.retryTransient=true; waitForDualApiRetry=async()=>{}');
    const fetch = t.app.scope.fetch;
    let calls = 0;
    t.app.scope.fetch = (...args) => { calls++; return fetch(...args); };
    let finalError;
    const pending = t.app.run('callDualApiSelfCheck({settings:getUiSettings()})');
    const check = assert.rejects(pending, error => { finalError=error; return error.code==='timeout' && error.attempts===2 && error.message.includes('300秒'); });
    await tick(); await t.advance(300001); await t.advance(300001); await check;
    assert.equal(calls, 2); assert.equal(t.timers.size, 0);
    t.app.scope.finalError=finalError;
    const message=t.app.run('dualApiFailureMessage(finalError)');
    assert.equal((message.match(/重试/g)||[]).length, 1);
});

test('manual retry advice is not falsely described as an automatic retry, and repeated formatting stays concise', () => {
    const app = plugin();
    assert.equal(app.run(`dualApiFailureMessage({code:'background_interrupted',message:'请回到前台后手动重试。',attempts:1})`), '请回到前台后手动重试。');
    const message=app.run(`dualApiFailureMessage({code:'timeout',message:'已超时。',attempts:2})`);
    app.scope.alreadyFormatted=message;
    assert.equal(app.run(`dualApiFailureMessage({code:'timeout',message:alreadyFormatted,attempts:2})`), message);
});

test('background stream completes through the same request after old timeout would expire', async () => {
    const t = timedStreamApp();
    const pending = t.app.run('callDualApiSelfCheck({settings:getUiSettings()})');
    await tick(); t.visible(false); await t.advance(240000);
    assert.equal(t.cancelled(), false);
    t.send('data: {"choices":[{"delta":{"content":"BACKGROUND_OK"},"finish_reason":"stop"}]}\n\n');
    assert.equal((await pending).text, 'BACKGROUND_OK');
    assert.equal(t.timers.size, 0); assert.equal(t.pageListeners.size, 0);
});

test('background disconnect is classified honestly and never automatically resends secondary request', async () => {
    const t = timedStreamApp();
    t.app.run('editDraft.dualApi.retryTransient = true');
    let calls = 0;
    const fetch = t.app.scope.fetch;
    t.app.scope.fetch = (...args) => { calls++; return fetch(...args); };
    const pending = t.app.run('callDualApiSelfCheck({settings:getUiSettings()})');
    await tick(); t.visible(false); t.fail();
    await assert.rejects(pending, error => error.code === 'background_interrupted' && error.transient === false);
    assert.equal(calls, 1); assert.equal(t.timers.size, 0); assert.equal(t.pageListeners.size, 0);
    assert.equal(t.app.run(`dualApiFailureMessage({code:'background_interrupted',message:'TEST_BACKGROUND'})`), 'TEST_BACKGROUND');
});

test('background protection limit produces a non-retryable error and closes the reader', async () => {
    const t = timedStreamApp();
    t.app.run('editDraft.dualApi.retryTransient = true');
    const pending = t.app.run('callDualApiSelfCheck({settings:getUiSettings()})');
    const check = assert.rejects(pending, error => error.code === 'background_interrupted' && error.message.includes('10分钟'));
    await tick(); t.visible(false); await t.advance(600001); await check;
    assert.equal(t.cancelled(), true); assert.equal(t.timers.size, 0); assert.equal(t.pageListeners.size, 0);
});

test('nonstream JSON body can finish in background without hitting foreground timeout', async () => {
    const t = timedStreamApp();
    t.app.run('editDraft.dualApi.stream=false');
    const pending = t.app.run('callDualApiSelfCheck({settings:getUiSettings()})');
    await tick(); t.visible(false); await t.advance(240000);
    t.send(JSON.stringify({choices:[{message:{content:'JSON_BACKGROUND_OK'}}]}));
    // Nonstreaming reads the complete HTTP body, not an SSE finish marker.
    t.close();
    assert.equal((await pending).text, 'JSON_BACKGROUND_OK');
    assert.equal(t.timers.size, 0); assert.equal(t.pageListeners.size, 0);
});

test('previous generation delayed end check cannot clear a newer run', () => {
    const app = plugin();
    const timers = [];
    app.scope.setTimeout = fn => { timers.push(fn); return timers.length; };
    app.run(`clearRuntimePrompts=()=>{}; pendingRun={startedAt:Date.now()-10000}; onGenerationEnded(); nextRun={startedAt:Date.now()-10000}; pendingRun=nextRun;`);
    timers.shift()();
    assert.equal(app.run('pendingRun === nextRun'), true);
    app.run('onGenerationEnded(); dualApiBusy=true');
    timers.shift()();
    assert.equal(app.run('pendingRun === nextRun'), true);
});

test('missing notification is reported as unconfirmed only after a grace period and remains receivable', async () => {
    const app = plugin();
    const timers = [];
    app.scope.setTimeout = fn => { timers.push(fn); return timers.length; };
    app.run(`clearRuntimePrompts=()=>{}; recorded=[];addRuntimeLog=(...args)=>recorded.push(args); pendingRun={startedAt:Date.now()-10000}; onGenerationEnded();`);
    timers.shift()(); await tick();
    assert.equal(app.run('recorded.length'),0);
    timers.shift()(); await tick();
    assert.equal(app.run('recorded.length'),1);
    assert.equal(app.run('recorded[0][0]'),'warning');
    assert.ok(app.run('pendingRun'));
});

function messageLifecycleApp() {
    const app=plugin();
    const timers=[];
    app.scope.setTimeout=(fn,delay)=>{timers.push({fn,delay});return timers.length};
    app.st.chatMetadata={};
    const check='<stsc_self_check>'+Array.from({length:20},(_,i)=>`<item id="q${i+1}"><answer>FIXTURE_ANSWER_${i+1}</answer></item>`).join('')+'</stsc_self_check>';
    app.st.chat=[{is_user:false,mes:check+'<content>FIXTURE_BODY</content>'}];
    app.run(`testSettings=clone(editDraft); testSettings.mode='single'; normalizeSettings=()=>testSettings; editDraft=testSettings;
        testQuestions=Array.from({length:20},(_,i)=>({id:'q'+(i+1),text:'测试题'+(i+1),type:'open',requireEvidence:false}));
        renderAll=()=>{}; clearCount=0; activePrompt='OLD_PROMPT'; clearRuntimePrompts=()=>{clearCount++;activePrompt=''};
        originalRun={mode:'single',questions:testQuestions,targetMessageFloor:0,startedAt:Date.now()-10000}; pendingRun=originalRun;`);
    return {...app,check,timers,fireEndChecks(){for(const timer of timers.splice(0))timer.fn()}};
}

async function endedRunApp(mode='single', initial=[]) {
    const app=partialDualApp({retry:false});
    const timers=[];
    let nextTimer=0;
    app.st.chatId='FIXTURE_CHAT'; app.st.chat=initial;
    app.scope.setTimeout=(fn,delay)=>{const id=++nextTimer;timers.push({id,fn,delay});return id};
    app.scope.clearTimeout=id=>{const index=timers.findIndex(timer=>timer.id===id);if(index>=0)timers.splice(index,1)};
    app.st.saveChat=async()=>{};
    const check='<stsc_self_check>'+[1,2,3,4].map(n=>`<item id="q${n}"><answer>NEW_ANSWER_${n}</answer><evidence>NEW_BASIS</evidence></item>`).join('')+'</stsc_self_check>';
    app.scope.fetch=async()=>responseText(check);
    app.scope.testMode=mode;app.run('testSettings.mode=testMode');
    await app.start();
    app.run('originalRun=pendingRun');
    return {...app,timers,check,
        pushReply(body='NEW_BODY'){
            const text=(mode==='single'?check:'')+'<content>'+body+'</content>';
            const message={is_user:false,mes:text,gen_started:new Date().toISOString()};
            app.st.chat.push(message);return app.st.chat.length-1;
        },
        async fire(){const list=timers.splice(0);for(const timer of list){timer.fn();await tick()}},
    };
}

test('end check recovers an already present current reply before a delayed listener reaches the plugin', async () => {
    for(const mode of ['single','dual_api']){
        const app=await endedRunApp(mode,[{is_user:true,mes:'FIXTURE_USER'}]);
        app.pushReply(); app.run('onGenerationEnded()');
        assert.equal(app.timers[0].delay,5000);
        await app.fire();
        assert.equal(app.run('pendingRun'),null);
        assert.equal(app.run('getLatestResult().answeredCount'),4);
        assert.equal(app.run('getLatestResult().mode'),mode);
        assert.equal(app.st.chat[1].mes,'<content>NEW_BODY</content>');
        await app.run('handleMessageReceived(1)');
        assert.equal(app.run('testSettings.logs.length'),1);
        assert.equal(app.run('testSettings.logs[0].level'),'info');
    }
});

test('a notification arriving after the grace notice still saves the real result without a duplicate failure', async () => {
    const app=await endedRunApp('single',[{is_user:true,mes:'FIXTURE_USER'}]);
    app.run('onGenerationEnded();onGenerationEnded()');
    assert.equal(app.timers.length,1);
    await app.fire(); assert.equal(app.timers[0].delay,30000);
    await app.fire();
    assert.equal(app.run('pendingRun===originalRun'),true);
    assert.equal(app.run('testSettings.logs.length'),1);
    assert.equal(app.run('testSettings.logs[0].level'),'warning');
    app.run('onGenerationEnded()'); assert.equal(app.timers.length,0);
    app.pushReply();await app.run('handleMessageReceived(1)');
    assert.equal(app.run('getLatestResult().answeredCount'),4);
    assert.equal(app.run('pendingRun'),null);
    assert.ok(!app.run('testSettings.logs').some(log=>log.level==='error'));
});

test('recovery never consumes an unchanged old AI reply during regeneration', async () => {
    const previous={is_user:false,mes:'OLD_HISTORY_NOT_A_NEW_REPLY'};
    const app=await endedRunApp('single',[previous]);
    app.run('onGenerationEnded()'); await app.fire();
    assert.equal(app.run('getLatestResult()'),null);
    assert.equal(previous.mes,'OLD_HISTORY_NOT_A_NEW_REPLY');
    previous.mes=app.check+'<content>REGENERATED_BODY</content>';
    previous.gen_started=new Date().toISOString();
    await app.fire();
    assert.equal(app.run('getLatestResult().answeredCount'),4);
    assert.equal(previous.mes,'<content>REGENERATED_BODY</content>');
    assert.ok(!JSON.stringify(app.st.chatMetadata).includes('OLD_HISTORY_NOT_A_NEW_REPLY'));
});

test('recovery rejects previous-generation timestamps even if a script changed the old text', async () => {
    const previous={is_user:false,mes:'OLD_BODY',gen_started:'2000-01-01T00:00:00Z'};
    const app=await endedRunApp('single',[previous]);
    previous.mes='OTHER_SCRIPT_EDIT_OF_OLD_BODY';
    app.run('onGenerationEnded()'); await app.fire(); await app.fire();
    assert.equal(app.run('getLatestResult()'),null);
    assert.equal(previous.mes,'OTHER_SCRIPT_EDIT_OF_OLD_BODY');
});

test('replacing an old message object with an identical clone does not make it a new reply', async () => {
    const app=await endedRunApp('single',[{is_user:false,mes:'UNCHANGED_OLD_REPLY'}]);
    app.st.chat[0]={...app.st.chat[0],swipe_id:4,gen_finished:'2099-01-01T00:00:00Z'};
    app.run('onGenerationEnded()'); await app.fire(); await app.fire();
    assert.equal(app.run('getLatestResult()'),null);
    assert.equal(app.st.chat[0].mes,'UNCHANGED_OLD_REPLY');
});

test('disabling the plugin while waiting for a notification prevents recovery or warning logs', async () => {
    const app=await endedRunApp('single',[{is_user:true,mes:'FIXTURE_USER'}]);
    app.pushReply(); app.run('onGenerationEnded();testSettings.enabled=false');
    await app.fire();
    assert.equal(app.run('pendingRun'),null); assert.equal(app.run('getLatestResult()'),null);
    assert.equal(app.run('testSettings.logs.length'),0);
    assert.ok(app.st.chat[1].mes.includes('<stsc_self_check>'));
});

test('recovery never scans a different chat or overwrites a newly started run', async () => {
    for(const changed of ['chat','run']){
        const app=await endedRunApp('single',[{is_user:true,mes:'FIXTURE_USER'}]);
        app.run('onGenerationEnded()');
        if(changed==='chat'){
            app.st.chatId='OTHER_CHAT'; app.st.chat=[{is_user:false,mes:'OTHER_CHAT_GREETING'}];
        }else{
            app.run('nextRun={startedAt:Date.now(),mode:"single"};pendingRun=nextRun');
        }
        const promptCount=app.prompts.length;
        await app.fire();
        assert.equal(app.run('getLatestResult()'),null);
        assert.equal(app.prompts.length,promptCount);
        if(changed==='chat')assert.equal(app.st.chat[0].mes,'OTHER_CHAT_GREETING');
        else assert.equal(app.run('pendingRun===nextRun'),true);
    }
});

test('quiet end signals during secondary work or a still-running main stream do not clear live prompts', async () => {
    const app=await endedRunApp('single',[{is_user:true,mes:'FIXTURE_USER'}]);
    app.run('dualApiBusy=true;onGenerationEnded()');
    assert.equal(app.timers.length,0);
    app.run('dualApiBusy=false');
    app.st.streamingProcessor={type:'normal',isFinished:false,isStopped:false};
    app.run('onGenerationEnded()');const count=app.prompts.length;
    await app.fire();
    assert.equal(app.prompts.length,count);assert.equal(app.run('pendingRun===originalRun'),true);
    app.st.streamingProcessor.isFinished=true;app.pushReply();
    app.run('onGenerationEnded()'); await app.fire();
    assert.equal(app.run('pendingRun'),null);assert.equal(app.run('getLatestResult().answeredCount'),4);
});

test('default injection migrates once to chat depth zero while preserving later explicit choices', () => {
    const app=plugin();
    app.run(`ctx().extensionSettings[STSC_MODULE]=clone(DEFAULT_SETTINGS);
        ctx().extensionSettings[STSC_MODULE].injection={position:'before',depth:0,role:'system'};
        normalizeSettings();`);
    assert.equal(app.run('normalizeSettings().injection.position'),'chat');
    assert.equal(app.run('normalizeSettings().injection.depth'),0);
    app.run("normalizeSettings().injection.position='before'");
    assert.equal(app.run('normalizeSettings().injection.position'),'before');
    for(const value of [{position:'before',depth:3,role:'system'},{position:'before',depth:0,role:'user'},{position:'prompt',depth:0,role:'system'},{position:'chat',depth:4,role:'assistant'}]){
        app.scope.customInjection=value;
        app.run('ctx().extensionSettings[STSC_MODULE]=clone(DEFAULT_SETTINGS);ctx().extensionSettings[STSC_MODULE].injection=clone(customInjection)');
        assert.deepEqual(JSON.parse(app.run('JSON.stringify(normalizeSettings().injection)')),value);
    }
});

test('single and strong prompts preserve existing thinking flow without changing native model settings', async () => {
    for(const hasMain of [false,true]){
        const app=partialDualApp();
        app.run('testSettings.mode="single"');
        app.st.chatCompletionSettings={show_thoughts:true,reasoning_effort:'max',use_sysprompt:false,
            prompts:[{identifier:'main',content:'EXISTING_PRESET_RULES'}],
            prompt_order:[{character_id:100001,order:hasMain?[{identifier:'main',enabled:true}]:[]}]};
        const original=JSON.stringify(app.st.chatCompletionSettings);
        await app.start();
        const injected=app.prompts.find(row=>row.key==='stsc_main'&&row.text)?.text;
        assert.ok(injected.includes('保留当前模型与预设原有的思考设置'));
        assert.ok(injected.includes('仍保留这个开头及原有流程'));
        assert.equal(JSON.stringify(app.st.chatCompletionSettings),original);
        assert.equal(app.run('testSettings.injection.position'),'chat');
        const strong=app.run('buildDualApiContractInjection(testQuestions,parseModelOutput('+JSON.stringify(partialCheck)+',testQuestions))');
        assert.ok(strong.includes('preserve_existing_reasoning_configuration: true'));
        assert.ok(!strong.includes('require_new_reasoning: false'));
    }
});

test('slow chat saving cannot turn a completed 20/20 result into a missing-body failure five seconds later', async () => {
    const app=messageLifecycleApp();
    let finishSave;
    app.st.saveChat=()=>new Promise(resolve=>{finishSave=resolve});
    app.run('onGenerationEnded()');
    assert.equal(app.timers[0].delay,5000);
    const pending=app.run('handleMessageReceived(0)');
    await tick();
    assert.equal(app.run('pendingRun'),null,'result is received before slow persistence finishes');
    assert.equal(app.run('getLatestResult().answeredCount'),20);
    assert.equal(app.run('getLatestResult().expectedCount'),20);
    assert.equal(app.run('testSettings.logs.length'),1);
    assert.equal(app.run('testSettings.logs[0].level'),'info');
    app.fireEndChecks();
    assert.equal(app.run('testSettings.logs.length'),1);
    assert.equal(app.st.chat[0].mes,'<content>FIXTURE_BODY</content>');
    finishSave(); await pending;
    assert.equal(app.run('testSettings.logs.length'),1);
});

test('an end notification received during chat saving does not create a new missing-message timer', async () => {
    const app=messageLifecycleApp();
    let finishSave;
    app.st.saveChat=()=>new Promise(resolve=>{finishSave=resolve});
    const pending=app.run('handleMessageReceived(0)'); await tick();
    app.run('onGenerationEnded(); onGenerationStopped()');
    assert.equal(app.timers.length,0); assert.equal(app.run('testSettings.logs.length'),1);
    finishSave(); await pending;
    assert.equal(app.run('getLatestResult().answeredCount'),20);
});

test('duplicate received events during saving cannot strip the result twice or replace it with a missing check', async () => {
    const app=messageLifecycleApp();
    let finishSave, saves=0;
    app.st.saveChat=()=>{saves++;return new Promise(resolve=>{finishSave=resolve})};
    const pending=app.run('handleMessageReceived(0)'); await tick();
    await app.run('handleMessageReceived(0)');
    assert.equal(saves,1); assert.equal(app.run('testSettings.logs.length'),1);
    assert.equal(app.run('getLatestResult().status'),'ok');
    assert.equal(app.run('getLatestResult().answeredCount'),20);
    finishSave(); await pending;
});

test('a slow result-metadata operation also cannot be mistaken for no AI message', async () => {
    const app=messageLifecycleApp();
    let finishMetadata;
    const saveLatest=app.run('saveLatestResult');
    app.scope.delayedMetadata=async result=>{await new Promise(resolve=>{finishMetadata=resolve});await saveLatest(result)};
    app.run('saveLatestResult=delayedMetadata; onGenerationEnded()');
    const pending=app.run('handleMessageReceived(0)'); await tick();
    assert.equal(app.run('pendingRun'),null);
    app.fireEndChecks(); assert.equal(app.run('testSettings.logs.length'),0);
    finishMetadata(); await pending;
    assert.equal(app.run('testSettings.logs.length'),1); assert.equal(app.run('getLatestResult().answeredCount'),20);
});

test('old save completion never clears a new run or its injection prompt', async () => {
    const app=messageLifecycleApp();
    let finishSave;
    app.st.saveChat=()=>new Promise(resolve=>{finishSave=resolve});
    app.run('onGenerationEnded()');
    const pending=app.run('handleMessageReceived(0)'); await tick();
    app.run(`nextRun={...originalRun,startedAt:Date.now()}; pendingRun=nextRun; activePrompt='NEXT_PROMPT';`);
    const clearCount=app.run('clearCount');
    app.fireEndChecks(); finishSave(); await pending;
    assert.equal(app.run('pendingRun===nextRun'),true);
    assert.equal(app.run('activePrompt'),'NEXT_PROMPT'); assert.equal(app.run('clearCount'),clearCount);
});

test('an old save finishing after a newer completed message cannot overwrite the latest result', async () => {
    const app=messageLifecycleApp();
    let finishOldSave, saves=0;
    app.st.saveChat=()=>++saves===1?new Promise(resolve=>{finishOldSave=resolve}):Promise.resolve();
    const old=app.run('handleMessageReceived(0)'); await tick();
    app.st.chat.push({is_user:false,mes:app.check+'<content>NEW_FIXTURE_BODY</content>'});
    app.run('pendingRun={...originalRun,targetMessageFloor:1,startedAt:Date.now()}');
    await app.run('handleMessageReceived(1)');
    assert.equal(app.run('getLatestResult().messageId'),1);
    finishOldSave(); await old;
    assert.equal(app.run('getLatestResult().messageId'),1);
    assert.equal(app.run('getLatestResult().answeredCount'),20);
    assert.equal(app.run('testSettings.logs.length'),2);
});

test('actual chat save errors produce a separate save warning, never a duplicate missing-body error', async () => {
    for (const synchronous of [false,true]) {
        const app=messageLifecycleApp();
        app.st.saveChat=()=>{
            const error=new Error('SYNTHETIC_CAUSE_NOT_FOR_USER_LOG');
            if(synchronous)throw error;
            return Promise.reject(error);
        };
        app.run('onGenerationEnded()');
        await app.run('handleMessageReceived(0)'); app.fireEndChecks();
        const logs=app.run('testSettings.logs');
        assert.equal(logs.length,2);
        const resultLog=logs.find(log=>log.stage==='本轮结果');
        const saveLog=logs.find(log=>log.stage==='聊天保存');
        assert.equal(resultLog.level,'info'); assert.equal(saveLog.level,'warning');
        assert.deepEqual(Array.from(saveLog.helpIds),[8]);
        assert.ok(!JSON.stringify(logs).includes('SYNTHETIC_CAUSE_NOT_FOR_USER_LOG'));
        assert.ok(!JSON.stringify(logs).includes('没有收到可保存的AI正文'));
        assert.equal(app.run('getLatestResult().answeredCount'),20);
    }
});

test('actually empty visible output remains a real error even after receiving a message event', async () => {
    const app=messageLifecycleApp();
    app.st.chat[0].mes=app.check;
    app.run('onGenerationEnded()');
    await app.run('handleMessageReceived(0)'); app.fireEndChecks();
    const logs=app.run('testSettings.logs');
    assert.equal(logs.length,1); assert.equal(logs[0].level,'error');
    assert.ok(logs[0].message.includes('没有生成可显示的正文'));
    assert.equal(app.st.chat[0].mes,'');
});

test('irrelevant received events do not suppress detection of a genuinely missing AI message', async () => {
    for (const kind of ['user','system','older-message']) {
        const app=messageLifecycleApp();
        if(kind==='user')app.st.chat[0].is_user=true;
        if(kind==='system')app.st.chat[0].is_system=true;
        if(kind==='older-message')app.run('pendingRun.targetMessageFloor=1');
        await app.run('handleMessageReceived(0)');
        assert.equal(app.run('pendingRun===originalRun'),true);
        app.run('onGenerationEnded()'); app.fireEndChecks(); await tick(); app.fireEndChecks(); await tick();
        const logs=app.run('testSettings.logs');
        assert.equal(logs.length,1); assert.equal(logs[0].level,'warning');
        assert.ok(logs[0].message.includes('未收到本轮AI消息通知'));
    }
});

test('active streams may exceed the old total timeout and all timers clear on success', async () => {
    const t = timedStreamApp();
    const pending = t.app.run('callDualApiSelfCheck({settings:getUiSettings()})');
    await tick();
    await t.advance(40000); t.send('data: {"choices":[{"delta":{"content":"A "}}]}\n\n'); await tick();
    await t.advance(40000); t.send(': heartbeat\n\n'); await tick();
    await t.advance(40000); t.send('data: {"choices":[{"delta":{"content":"B"},"finish_reason":"stop"}]}\n\n');
    assert.equal((await pending).text, 'A B');
    assert.equal(t.timers.size, 0);
});

test('a stream with no activity times out, cancels its reader and clears its total timer', async () => {
    const t = timedStreamApp();
    const pending = t.app.run('callDualApiSelfCheck({settings:getUiSettings()})');
    const check = assert.rejects(pending, error => error.code === 'timeout' && error.message.includes('连续未收到数据'));
    await tick(); await t.advance(60001); await check;
    assert.equal(t.cancelled(), true);
    assert.equal(t.timers.size, 0);
});

test('heartbeats cannot bypass the streaming overall deadline', async () => {
    const t = timedStreamApp();
    const pending = t.app.run('callDualApiSelfCheck({settings:getUiSettings()})');
    const check = assert.rejects(pending, error => error.code === 'timeout' && error.message.includes('180秒流式总等待上限'));
    await tick();
    for (let i = 0; i < 4; i++) { await t.advance(40000); t.send(': heartbeat\n\n'); await tick(); }
    await t.advance(20001); await check;
    assert.equal(t.cancelled(), true);
    assert.equal(t.timers.size, 0);
});

test('interrupted streams retry only once with a fresh accumulator and compact context', async () => {
    const app = plugin();
    app.run(`buildDualApiMessages = () => [{role:'user',content:'TEST'}]; waitForDualApiRetry = async () => {};`);
    let calls = 0;
    app.scope.fetch = async () => new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: ++calls === 1 ? 'PARTIAL' : 'FINAL' }, finish_reason: calls === 1 ? null : 'stop' }] }) + '\n\n');
    const result = await app.run('callDualApiSelfCheck({settings:getUiSettings()})');
    assert.equal(calls, 2);
    assert.equal(result.text, 'FINAL');
    assert.equal(result.compact, true);
});

test('complete-looking stream XML is not injected into main API before the provider finishes', async () => {
    const app = plugin();
    app.run(`testSettings = clone(editDraft); testSettings.dualApi.retryTransient = false; normalizeSettings = () => testSettings;
        getActiveQuestions = getDualApiQuestions = () => [{id:'q1',text:'问题',requireEvidence:false}];
        getActiveReferences = getSelectedTemporaryInstructions = () => [];
        clearRuntimePrompts = applyReferencePrompts = applyTemporaryPrompt = () => {};
        injected = false; applyDualApiMainPrompt = () => { injected = true; };`);
    let controller;
    app.scope.fetch = async () => new Response(new ReadableStream({ start(c) { controller = c; } }));
    const pending = app.run('sillyTavernSelfCheckInterceptor([],10000,()=>{},"normal")');
    await tick();
    const xml = '<stsc_self_check><item id="q1"><answer>结论</answer></item></stsc_self_check>';
    controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({choices:[{delta:{content:xml}}]}) + '\n\n'));
    await tick();
    assert.equal(app.run('injected'), false);
    controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
    await pending;
    assert.equal(app.run('injected'), true);
    assert.equal(app.run('pendingRun.mode'), 'dual_api');
});

test('HTTP200 provider errors and empty/safety results are no longer misreported as key errors', () => {
    const app = plugin();
    for (const payload of [
        {error:{message:'Google AI Studio Candidate text empty'}},
        {error:{message:'Prompt was blocked due to : SAFETY'}},
        {error:{message:'Unknown provider failure'}},
    ]) {
        app.scope.errorToFormat = adapters.providerError(200, payload);
        const text = app.run('dualApiFailureMessage(errorToFormat)');
        assert.ok(!text.includes('通常是API密钥错误'), text);
    }
    app.scope.errorToFormat = adapters.providerError(200,{error:{message:'Unauthorized'}});
    assert.ok(app.run('dualApiFailureMessage(errorToFormat)').includes('密钥错误'));
});

test('inline help is a keyboard button with inert explanation content, escaped titles and no credential copy', () => {
    const app=plugin();
    const markup=app.run(`uiHelp('<img src=x onerror=alert(1)>','<p>仅为合成说明。</p>')`);
    assert.match(markup,/type="button" data-ui-help aria-haspopup="dialog"/);
    assert.match(markup,/<template data-ui-help-content>/);
    assert.ok(!markup.includes('<img'));
    app.run('renderSettingsTab()');
    const settings=app.html['#stsc_tab_settings'];
    const help=[...settings.matchAll(/<template data-ui-help-content>([\s\S]*?)<\/template>/g)].map(m=>m[1]);
    assert.ok(help.length>=15);
    assert.ok(help.every(item=>!item.includes('TEST_SECRET')));
    assert.ok(help.some(item=>item.includes('System role')&&item.includes('Assistant role')));
    assert.match(settings,/stsc-disclosure stsc-runtime-details/);
});

test('renaming a preset updates the draft without rebuilding the clicked controls', () => {
    const app=plugin();
    app.run(`let fullRenderCount=0;renderAll=()=>{fullRenderCount++};renderManagerSubtitle=renderStatusTab=renderFloating=()=>{};
        editDraft.presets=[createPreset('原合成预设')];editDraft.ui.editingGeneralPresetId=editDraft.presets[0].id;`);
    app.event('change','#stsc_preset_name','新的合成名称');
    assert.equal(app.run('getEditingPreset().name'),'新的合成名称');
    assert.equal(app.run('editDirty'),true);
    assert.equal(app.run('fullRenderCount'),0);
});

test('help buttons are siblings of labels, never implicitly activated by a whole label row', () => {
    const app=plugin();
    app.run(`editDraft.presets=[createPreset('合成预设')];editDraft.ui.editingGeneralPresetId=editDraft.presets[0].id;
        editDraft.references=[createReference('合成资料')];
        editDraft.temporaryInstructions=[createTemporaryInstruction()];
        renderPresetsTab();renderReferencesTab();renderTemporaryTab();renderSettingsTab();renderAppearanceTab();renderReferencePlansDialog();`);
    const markup=Object.values(app.html).join('\n');
    const labels=[...markup.matchAll(/<label\b[^>]*>([\s\S]*?)<\/label>/g)];
    assert.ok(labels.length>20);
    assert.ok(labels.every(match=>!match[1].includes('data-ui-help')), 'labels must not own a help button');
    assert.match(markup,/stsc-help-label-row/);
    assert.match(markup,/id="stsc_update_notices_enabled"/);
});

test('the plugin uses its independent light palette by default and retires the forced beta.4/5 palette once', () => {
    const app=plugin();
    assert.equal(app.run('normalizeSettings().appearance.theme'),'default');
    app.run(`const saved=ctx().extensionSettings[STSC_MODULE];
        saved.appearance.theme='nocturne';saved.migrations.nocturneThemeV1=true;
        let saves=0;ctx().saveSettingsDebounced=()=>saves++;`);
    assert.equal(app.run('normalizeSettings().appearance.theme'),'default');
    assert.equal(app.run('normalizeSettings().appearance.theme'),'default');
    assert.equal(app.run('saves'),1);
    assert.equal(app.requestBodies.length,0);
});

test('the retired moonlight palette falls back without resetting floating settings', () => {
    const app = plugin();
    app.run(`const prefs = normalizeSettings().appearance;
        Object.assign(prefs, { theme: 'blue', themeMode: 'invalid', floatingEnabled: true, floatingWidth: 570 });`);
    assert.equal(app.run('normalizeSettings().appearance.theme'), 'default');
    assert.equal(app.run('normalizeSettings().appearance.themeMode'), 'day');
    assert.equal(app.run('normalizeSettings().appearance.floatingWidth'), 570);
    assert.equal(app.run('normalizeSettings().appearance.floatingEnabled'), true);
});

test('five daytime palettes and night variants preview, save and discard independently', () => {
    const app = plugin();
    app.run('normalizeSettings();beginEditSession();renderAppearanceTab();renderAll=()=>{};refreshPluginUpdateNotice=()=>{};renderFloating=()=>{}');
    const markup = app.html['#stsc_tab_appearance'];
    assert.equal(markup.match(/name="stsc_theme"/g).length, 5);
    for (const name of ['晴空蓝','樱雾粉','青磁绿','木藤紫','奶杏金','日间','夜间']) assert.ok(markup.includes(name));
    assert.doesNotMatch(markup, /月光蓝|跟随酒馆/);
    const pick = id => app.event('change','input[name="stsc_theme"]',id);
    const mode = value => app.event('change','input[name="stsc_mode"]',value);
    pick('rose'); mode('night');
    assert.equal(app.run('getUiSettings().appearance.themeMode'), 'night');
    assert.equal(app.run('normalizeSettings().appearance.themeMode'), 'day');
    app.run('discardEditDraft()');
    assert.equal(app.run('getUiSettings().appearance.theme'),'default');
    assert.equal(app.run('getUiSettings().appearance.themeMode'),'day');
    for (const id of ['default','rose','mint','violet','gold']) {
        for (const value of ['day','night']) {
            pick(id); mode(value); app.run('commitEditDraft({notify:false})');
            assert.equal(app.run('normalizeSettings().appearance.theme'),id);
            assert.equal(app.run('normalizeSettings().appearance.themeMode'),value);
        }
    }
    assert.equal(app.requestBodies.length,0);
});

test('the interface uses its own colors and its launcher reuses the header artwork', () => {
    const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
    const markup = readFileSync(new URL('../settings.html', import.meta.url), 'utf8');
    assert.doesNotMatch(css, /--SmartTheme/i);
    const headerPath = markup.match(/id="stsc_moon_star" d="([^"]+)"/)?.[1];
    const launcher = markup.match(/<button id="stsc_floating_button"[\s\S]*?<\/button>/)?.[0];
    assert.ok(headerPath && launcher?.includes('<path d="' + headerPath + '"'), 'draw the moon inline; the host removes SVG use elements');
    assert.doesNotMatch(launcher, /<defs|Gradient|<rect/);
    assert.match(launcher, /fill="currentColor"/);
    assert.match(css, /\.stsc-moon-art\s*\{[^}]*var\(--stsc-moon\)/);
    assert.match(css, /\.stsc-floating-icon\s*\{[^}]*background: transparent;[^}]*box-shadow: none;/);
    assert.doesNotMatch(launcher, /<use\b/);
    assert.match(css, /\.stsc-floating-icon\s*\{[^}]*opacity: var\(--stsc-idle-opacity/);
});

test('only the former default launcher opacity migrates and later custom choices survive', () => {
    for (const [beta8, previous, expected] of [[false, 0.94, 0.8], [false, 0.42, 0.42], [true, 0.42, 0.8], [true, 0.94, 0.94], [true, 0.32, 0.32], [true, 1, 1]]) {
        const app = plugin();
        assert.equal(app.run('normalizeSettings().appearance.floatingOpacity'), 0.8);
        app.scope.previousOpacity = previous;
        app.scope.beta8 = beta8;
        app.run('const current=normalizeSettings();current.appearance.floatingOpacity=previousOpacity;current.migrations={idleIconV1:beta8};');
        assert.equal(app.run('normalizeSettings().appearance.floatingOpacity'), expected);
        app.run('normalizeSettings().appearance.floatingOpacity=0.42');
        assert.equal(app.run('normalizeSettings().appearance.floatingOpacity'), 0.42);
        assert.equal(app.requestBodies.length, 0);
    }
});

test('compact floating defaults migrate old defaults once but preserve custom dimensions', () => {
    const app=plugin();
    assert.equal(app.run('normalizeSettings().appearance.floatingWidth'),360);
    assert.equal(app.run('normalizeSettings().appearance.floatingHeight'),480);
    app.run(`const current=normalizeSettings();current.appearance.floatingWidth=420;current.appearance.floatingHeight=640;current.migrations.compactFloatingV1=false;`);
    assert.equal(app.run('normalizeSettings().appearance.floatingWidth'),360);
    assert.equal(app.run('normalizeSettings().appearance.floatingHeight'),480);
    app.run(`const saved=normalizeSettings();saved.appearance.floatingWidth=570;saved.appearance.floatingHeight=730;saved.migrations.compactFloatingV1=false;`);
    assert.equal(app.run('normalizeSettings().appearance.floatingWidth'),570);
    assert.equal(app.run('normalizeSettings().appearance.floatingHeight'),730);
    app.run('normalizeSettings().appearance.floatingWidth=420;normalizeSettings().appearance.floatingHeight=640');
    assert.equal(app.run('normalizeSettings().appearance.floatingWidth'),420,'later explicit sizes are not migrated again');
    assert.equal(app.run('normalizeSettings().appearance.floatingHeight'),640);
});

test('floating check uses collapsed answer cards with explicit missing states and escaped full details', () => {
    const app=plugin();
    app.run(`getLatestResult=()=>({status:'dual_partial',timestamp:1,characterName:'合成角色',answeredCount:1,expectedCount:3,
        formatIssues:['合成缺项提示'],answers:[
        {question:'<img src=x> 完整问题',answer:'合成答案',evidence:'',requireEvidence:true},
        {question:'未答问题',answer:'',evidence:'',requireEvidence:false},
        {question:'已答问题',answer:'完整答案',evidence:'依据',requireEvidence:true}]});renderFloatingCheckPage();`);
    const html=app.html['#stsc_floating_content'];
    assert.equal((html.match(/<details class="stsc-floating-answer">/g)||[]).length,3);
    assert.match(html,/缺依据/);assert.match(html,/未回答/);assert.match(html,/已回答/);
    assert.match(html,/展开全部/);assert.match(html,/&lt;img src=x&gt; 完整问题/);
    assert.ok(!html.includes('<img src=x>'));
    assert.match(html,/该题AI未作出回答/);
    assert.match(html,/stsc-floating-issues/);
});
