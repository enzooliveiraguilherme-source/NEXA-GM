const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const planningSource = fs.readFileSync(require.resolve('../js/planting-planning.js'), 'utf8');
const storeSource = fs.readFileSync(require.resolve('../js/operations/cloud-store.js'), 'utf8');
const feature = { properties: { Fazenda: 'FE', Campo: 'FE 01', Area: 12.5 } };

function harness({ plans = [], records = [], seedCycles = [], role = 'projetista', userRole = 'editor' } = {}) {
    const calls = [];
    const savedPlans = [...plans];
    const repository = {
        async listFields() { return [feature]; }, async listFarmRecords() { return records; },
        async listFarmPlans() { return savedPlans; },
        async savePlan(plan) {
            calls.push(structuredClone(plan));
            const index = savedPlans.findIndex(p => p.operationType === plan.operationType && p.fazenda === plan.fazenda && p.gleba === plan.gleba && String(p.ano) === String(plan.ano) && p.cultura === plan.cultura);
            const result = { ...(index < 0 ? {} : savedPlans[index]), ...structuredClone(plan), id: `plan-${index < 0 ? savedPlans.length : index}` };
            if (index < 0) savedPlans.push(result); else savedPlans[index] = result;
            return result;
        }, async saveRecords() { return []; }, async listHistory() { return []; }
    };
    const elements = new Map(), dialogs = [];
    const document = { getElementById(id) { return elements.get(id) || null; } };
    const window = { portalAccessRole: role, SeedCycleCatalog: { rows: seedCycles, isExcluded: () => false }, PlantingMaps: { varietyColor: () => '#123456' }, GeoOperations: { createRepository: () => repository } };
    const context = vm.createContext({ window, document, console, Date, Map, Set, Object, String, Number, structuredClone,
        document: { ...document, createElement(tag) { const dialog=makeDialog();dialogs.push(dialog);return dialog; }, body: { append() {} } } });
    vm.runInContext(storeSource, context);
    vm.runInContext(planningSource, context);
    const store = window.GeoCloudStore.create({}, 'FE');
    const state = { currentTab: 'plantio', currentSubTab: 'planejamento-plantio', currentAno: '2026', currentCultura: 'Soja', userRole, culturas: [], cloudStore: store,
        map: { openPopup(html) { this.popup = html; } }, geojsonLayer: { getLayers: () => [] } };
    return { window, state, store, calls, savedPlans, dialogs };
}
function makeDialog() {
    const handlers={},nodes=new Map();
    const field=value=>({value,required:false,attributes:{},setAttribute(k,v){this.attributes[k]=v;},getAttribute(k){return this.attributes[k];},focus(){},addEventListener(name,fn){this[name]=fn;}});
    const form={elements:{culture:field('Soja'),otherCulture:field(''),variety:field('')}};
    const element={style:{},className:'',innerHTML:'',addEventListener(name,fn){handlers[name]=fn;},querySelector(selector){
        if(selector==='form')return form;
        if(!nodes.has(selector))nodes.set(selector,{onclick:null,textContent:'',innerHTML:'',hidden:true,attributes:{},setAttribute(k,v){this.attributes[k]=v;},addEventListener(name,fn){this[name]=fn;},classList:{toggle(){}}});return nodes.get(selector);
    },querySelectorAll(){return [];},showModal(){},close(){handlers.close?.();},remove(){}};
    return element;
}

test('salva cultura planejada diferente do filtro e mantém variedade e demais talhões', async () => {
    const other = { operationType: 'plantio', fazenda: 'FE', gleba: 'PLANEJAMENTO_VISUAL', ano: '2026', cultura: 'Soja', produto: 'Plantio', plannedFields: [{ fazenda: 'FE', campo: 'FE 02', culturaPlanejada: 'Milho', variedadePlanejada: 'Híbrido B' }] };
    const h = harness({ plans: [other] }); await h.store.load();
    await h.window.PlantingPlanning.save(h.state, feature, 'Milho', 'Híbrido A');
    const saved = h.store.getPlanDetails().find(p => p.cultura === 'Soja');
    assert.equal(saved.gleba, 'PLANEJAMENTO_VISUAL');
    assert.deepEqual(saved.plannedFields.map(p => [p.campo, p.culturaPlanejada, p.variedadePlanejada]), [['FE 02', 'Milho', 'Híbrido B'], ['FE 01', 'Milho', 'Híbrido A']]);
    assert.equal(h.calls[0].cultura, 'Soja');
});

test('variedades sugeridas persistem após salvar e recarregar planos, filtradas pela cultura planejada', async () => {
    const h = harness({
        records: [
            { operationType: 'plantio', fazenda: 'FE', campo: 'FE 01', ano: '2026', cultura: 'Milho', produto: 'Plantio', variedadeSemente: 'Milho do registro' },
            { operationType: 'plantio', fazenda: 'FE', campo: 'FE 01', ano: '2026', cultura: 'Soja', produto: 'Plantio', variedadeSemente: 'Soja do registro' }
        ],
        seedCycles: [
            { culture: 'Milho', variety_name: 'Milho do ciclo ativo', archived: false },
            { culture: 'Milho', variety_name: 'Milho arquivado', archived: true },
            { culture: 'Soja', variety_name: 'Soja do ciclo ativo', archived: false }
        ]
    });
    await h.store.load();
    await h.window.PlantingPlanning.save(h.state, feature, 'Milho', 'Milho do plano');
    await h.window.PlantingPlanning.save(h.state, feature, 'Milho', 'Milho substituto');
    await h.window.PlantingPlanning.save(h.state, feature, '', '', true);

    const reloadedStore = h.window.GeoCloudStore.create({}, 'FE');
    await reloadedStore.load();
    h.state.cloudStore = reloadedStore;
    const milho = h.window.PlantingPlanning.varieties(h.state, 'Milho');
    assert.ok(milho.includes('Milho do plano'));
    assert.ok(milho.includes('Milho do registro'));
    assert.ok(milho.includes('Milho do ciclo ativo'));
    assert.ok(milho.includes('Milho do plano'));
    assert.ok(milho.includes('Milho substituto'));
    assert.ok(!milho.includes('Milho arquivado'));
    assert.ok(!milho.some(name => name.startsWith('Soja')));
    const soja = h.window.PlantingPlanning.varieties(h.state, 'Soja');
    assert.deepEqual(Array.from(soja), ['Soja do ciclo ativo', 'Soja do registro']);
    assert.equal(h.window.PlantingPlanning.assignment(h.state, feature), undefined);
});

test('plano visual isola safra, cultura e fazenda no armazenamento', async () => {
    const h = harness(); await h.store.load();
    await h.window.PlantingPlanning.save(h.state, feature, 'Soja', 'V1');
    h.state.currentAno = '2027'; await h.window.PlantingPlanning.save(h.state, feature, 'Soja', 'V2');
    h.state.currentAno = '2026'; h.state.currentCultura = 'Milho'; await h.window.PlantingPlanning.save(h.state, feature, 'Soja', 'V3');
    assert.equal(h.store.getPlanDetails().length, 3);
    assert.deepEqual([...new Set(h.store.getPlanDetails().map(p => `${p.ano}/${p.cultura}/${p.fazenda}`))], ['2026/Soja/FE', '2027/Soja/FE', '2026/Milho/FE']);
    await assert.rejects(h.store.savePlan({ operationType:'plantio', fazenda:'PA', gleba:'PLANEJAMENTO_VISUAL', ano:'2026', cultura:'Soja', produto:'Plantio' }, []), /fazendas liberadas/);
});

test('remover apaga somente o talhão escolhido e conserva os demais planejamentos', async () => {
    const plan = { operationType:'plantio', fazenda:'FE', gleba:'PLANEJAMENTO_VISUAL', ano:'2026', cultura:'Soja', produto:'Plantio', plannedFields:[
        {fazenda:'FE',campo:'FE 01',culturaPlanejada:'Milho',variedadePlanejada:'A'}, {fazenda:'FE',campo:'FE 02',culturaPlanejada:'Soja',variedadePlanejada:'B'}] };
    const h=harness({plans:[plan]}); await h.store.load();
    await h.window.PlantingPlanning.save(h.state,feature,'','',true);
    assert.deepEqual(h.store.getPlanDetails()[0].plannedFields.map(p=>p.campo),['FE 02','FE 01']);
    assert.equal(h.window.PlantingPlanning.assignment(h.state, feature), undefined);
    assert.equal(h.window.PlantingPlanning.varieties(h.state, 'Milho').includes('A'), true);
    assert.equal(h.window.PlantingPlanning.assignment(h.state, { properties: { Fazenda:'FE', Campo:'FE 02' } }).culturaPlanejada, 'Soja');
});

test('viewer não pode gravar e consulta tooltip sem datas com texto escapado', async () => {
    const h=harness({role:'visualizador',userRole:'visualizador'}); await h.store.load();
    await assert.rejects(h.window.PlantingPlanning.save(h.state,feature,'Soja','V'), /perfil não permite editar/);
    const malicious={properties:{Fazenda:'<img src=x>',Campo:'<svg onload=alert(1)>',Area:1}};
    const html=h.window.PlantingPlanning.tooltip(h.state,malicious);
    assert.match(html,/&lt;svg/); assert.match(html,/&lt;img/); assert.doesNotMatch(html,/<svg|<img/);
    assert.match(html,/Sem planejamento/); assert.doesNotMatch(html,/dataPlantio|Colheita|\d{4}-\d{2}-\d{2}/);
    assert.deepEqual(h.window.PlantingPlanning.style(h.state,malicious).fillColor,'#94a3b8');
});

test('janela permite trocar cultura e atualiza variedades antes de salvar',async()=>{
 const h=harness({seedCycles:[{culture:'Milho',variety_name:'Híbrido milho',archived:false},{culture:'Feijão',variety_name:'Feijão teste',archived:false}]});await h.store.load();
 h.window.PlantingPlanning.open(h.state,feature,()=>{});const dialog=h.dialogs.at(-1),form=dialog.querySelector('form');
 assert.doesNotMatch(dialog.innerHTML,/<datalist|list="planned-varieties"/);assert.match(dialog.innerHTML,/role="listbox"/);assert.match(dialog.innerHTML,/<select name="culture"/);assert.match(dialog.innerHTML,/Feijão/);assert.match(dialog.innerHTML,/Gergelim/);
 form.elements.variety.value='Variedade antiga';form.elements.culture.value='Milho';form.elements.culture.change();
 assert.equal(form.elements.variety.value,'');assert.match(dialog.querySelector('#planned-varieties').innerHTML,/Híbrido milho/);assert.doesNotMatch(dialog.querySelector('#planned-varieties').innerHTML,/Feijão teste/);
 form.elements.variety.value='HÍBRIDO';form.elements.variety.input();assert.match(dialog.querySelector('#planned-varieties').innerHTML,/seed-suggestion-item/);assert.equal(form.elements.variety.attributes['aria-expanded'],'true');dialog.querySelector('#planned-varieties').onclick({target:{closest(){return {dataset:{variety:'Híbrido milho'}};}}});assert.equal(form.elements.variety.value,'Híbrido milho');assert.equal(form.elements.variety.attributes['aria-expanded'],'false');form.onsubmit({preventDefault(){}});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(h.window.PlantingPlanning.assignment(h.state,feature).culturaPlanejada,'Milho');
});
test('planejamento usa a cor da variedade e cultura, com preenchimento sólido',async()=>{
 const h=harness();await h.store.load();h.window.PlantingMaps.varietyColor=(name,culture)=>name==='DKB360 PRO3'&&culture==='Milho'?'#E15759':'#94a3b8';
 await h.window.PlantingPlanning.save(h.state,feature,'Milho','DKB360 PRO3');const before=JSON.stringify(h.store.getPlanDetails());
 const style=h.window.PlantingPlanning.style(h.state,feature);assert.equal(style.fillColor,'#E15759');assert.equal(style.fillOpacity,1);assert.equal(JSON.stringify(h.store.getPlanDetails()),before);
});
