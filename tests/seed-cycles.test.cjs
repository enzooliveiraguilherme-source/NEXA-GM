const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
function setup(options = {}) {
    let stored = [{ id: 1, variety_name: 'Olimpo', culture: 'Soja', cycle_days: 114, version: 1 }, ...(options.persistedRows || [])];
    let writes = 0, events = 0, failure = false, conflict = false;
    const context = { document: { addEventListener() {} }, console: { warn() {} }, CustomEvent: function(name) { this.type = name; } };
    context.window = context; context.portalAccessRole = options.role || 'admin'; context.dispatchEvent = () => { events++; };
    context.supabaseClient = { from(table) {
        let payload = null, updating = false, target;
        const query = { select() { return this; }, order() { return this; }, eq(key,value) { if (key === 'id') target=value; return this; },
            async range() { return failure ? { error: Error('offline') } : { data: table === 'seed_varieties' ? [{ name: 'NEO780' }] : stored.map(row => ({ ...row })), count: table === 'seed_varieties' ? 1 : stored.length }; },
            insert(input) { payload = input; return this; }, update(input) { payload = input; updating = true; return this; },
            async maybeSingle() { writes++; if (failure) return { error: { code: '42501' } }; if (conflict) return { data: null };
                const current = stored.find(row => row.id === target);
                const row = { ...current, ...payload, id: updating ? target : Math.max(0,...stored.map(row=>row.id))+1, version: updating ? current.version+1 : 1 };
                stored = stored.filter(value=>value.id !== row.id).concat(row); return { data: row }; }
        }; return query;
    } };
    vm.createContext(context);
    for (const path of ['../js/planting-forecast.js','../js/seed-cycles.js']) vm.runInContext(fs.readFileSync(require.resolve(path), 'utf8'), context);
    return { api: context.SeedCycleCatalog, F: context.PlantingForecast, writes: () => writes, events: () => events, fail: () => { failure = true; }, conflict: () => { conflict = true; }, source: fs.readFileSync(require.resolve('../js/seed-cycles.js'), 'utf8') };
}
test('culturas fixas e culturas persistidas ficam disponíveis; cultura personalizada salva e recarrega sem ciclo', async () => {
    const h = setup({ persistedRows: [
        { id: 2, variety_name: 'V1', culture: 'Cultura Persistida', cycle_days: null, version: 1 },
        { id: 3, variety_name: 'V2', culture: 'Outra Persistida', cycle_days: 98, version: 1 }
    ] });
    await h.api.load();
    for (const culture of ['Soja', 'Milho', 'Feijão', 'Braquiária', 'Gergelim', 'Cultura Persistida', 'Outra Persistida']) {
        assert.ok(h.api.cultures().includes(culture), `cultura disponível: ${culture}`);
    }
    assert.equal(h.api.cultures().filter(value => value === 'Soja').length, 1);
    const custom = await h.api.save({ variety_name: 'Cultivar X', culture: 'Cultura livre', cycle_days: '' });
    assert.equal(custom.cycle_days, null);
    assert.ok(h.api.cultures().includes('Cultura livre'));
    await h.api.load();
    assert.ok(h.api.cultures().includes('Cultura livre'));
    assert.equal(h.api.rows.find(row => row.variety_name === 'Cultivar X').cycle_days, null);
});
test('formulário oferece select de culturas e campo condicional para Outra cultura', () => {
    const h = setup();
    assert.match(h.source, /id="seed-cycles-culture" required><\/select>/);
    assert.match(h.source, /id="seed-cycles-other-culture-label"[^>]*hidden[^>]*>Outra cultura<input id="seed-cycles-other-culture"/);
    assert.match(h.source, /other\.value='__other__';other\.textContent='Outra cultura/);
    assert.match(h.source, /function syncOtherCulture\(\)/);
    assert.match(h.source, /\$\('seed-cycles-other-culture'\)\.required=other/);
    assert.match(h.source, /culture: \$\('seed-cycles-culture'\)\.value === '__other__' \? \$\('seed-cycles-other-culture'\)\.value/);
});
test('catálogo carregado substitui ciclos fixos, inclusive ciclo removido', async () => {
    const h = setup(); await h.api.load();
    assert.equal(h.F.cycleDays('Olimpo'), 114); assert.equal(h.F.cycleDays('NEO 790'), null);
    h.F.configureCycles([{ variety_name: 'Olimpo', culture: 'Soja', cycle_days: 120 }, { variety_name: 'NEO790', culture: 'Soja', cycle_days: 110 }]);
    assert.equal(h.F.harvestDate('2026-10-15', h.F.cycleDays('Olimpo')), '2027-02-12');
    assert.equal(h.F.cycleDays('neo 790'), 110); assert.equal(h.F.cycleDays('Olimpo','Milho'), null);
    h.F.configureCycles([{ variety_name: 'Olimpo', culture: 'Soja', cycle_days: null }]); assert.equal(h.F.cycleDays('Olimpo'), null);
});
test('admin salva ciclo e recalcula imediatamente sem alterar data de plantio', async () => {
    const h = setup(); await h.api.load();
    const record = { status: 'concluido', areaRealizada: 10, variedadeSemente: 'Olimpo', dataPlantio: '2026-10-15' };
    await h.api.save({ variety_name: 'Olimpo', culture: 'Soja', cycle_days: '120' }, h.api.rows[0]);
    assert.equal(h.F.project({ properties: { Area: 10 } }, record, 'Soja').estimatedDate, '2027-02-12');
    assert.equal(record.dataPlantio, '2026-10-15'); assert.equal(h.writes(), 1); assert.ok(h.events() >= 2);
});
test('projetista e visualizador não enviam gravação; validação rejeita ciclo inválido', async () => {
    for (const role of ['projetista','visualizador']) { const h = setup({role}); await assert.rejects(h.api.save({variety_name:'X',culture:'Soja',cycle_days:114}), /Somente administradores/); assert.equal(h.writes(),0); }
    const h = setup(); for (const days of ['0','-1','1.5','731','abc']) assert.throws(() => h.api.validate({variety_name:'X',culture:'Soja',cycle_days:days}));
    assert.throws(() => h.api.validate({variety_name:' ',culture:'Soja',cycle_days:114}));
    assert.equal(h.api.validate({variety_name:'X',culture:'Soja',cycle_days:''}).cycle_days,null);
});
test('falha de consulta não reutiliza prazos fixos ou dados antigos', async () => {
    const h = setup(); await h.api.load(); h.fail(); assert.equal(await h.api.load(), false);
    assert.equal(h.api.available, false); assert.equal(h.F.cycleDays('Olimpo'), null); assert.equal(h.F.cycleDays('NEO 790'), null);
});
test('falha e conflito não confirmam ciclo nem sobrescrevem cache', async () => {
    const h = setup(); await h.api.load(); h.conflict();
    await assert.rejects(h.api.save({variety_name:'Olimpo',culture:'Soja',cycle_days:120},h.api.rows[0]), /cadastro mudou/);
    assert.equal(h.F.cycleDays('Olimpo'),114);
    const denied=setup(); await denied.api.load(); denied.fail();
    await assert.rejects(denied.api.save({variety_name:'Olimpo',culture:'Soja',cycle_days:120},denied.api.rows[0]), /perfil/);
    assert.equal(denied.F.cycleDays('Olimpo'),114);
});

test('excluir e restaurar preserva plantio e ciclo original sem reaparecer após recarregar', async () => {
    const h=setup(); await h.api.load();
    const record={status:'concluido',areaRealizada:10,variedadeSemente:'Olimpo',dataPlantio:'2026-10-15'};
    const before=JSON.stringify(record), field={properties:{Area:10}};
    await h.api.archive(h.api.rows[0]);
    assert.equal(h.F.cycleDays('Olimpo'),null); assert.equal(h.api.isExcluded('OLIMPO','soja'),true);
    assert.equal(h.api.names.includes('Olimpo'),false);
    assert.equal(h.F.project(field,record,'Soja').planted,true);
    assert.equal(h.F.project(field,record,'Soja').estimatedDate,null); assert.equal(JSON.stringify(record),before);
    await h.api.load(); assert.equal(h.api.names.includes('Olimpo'),false); assert.equal(h.F.cycleDays('Olimpo'),null);
    await h.api.save(h.api.rows[0],h.api.rows[0]);
    assert.equal(h.api.isExcluded('Olimpo'),false); assert.equal(h.F.cycleDays('Olimpo'),114);
    assert.equal(h.F.project(field,record,'Soja').estimatedDate,'2027-02-06');
});
test('variedade antiga sem ciclo também pode ser excluída e não volta pela lista original', async()=>{
    const h=setup();await h.api.load();assert.ok(h.api.names.includes('NEO780'));
    await h.api.archive({variety_name:'NEO780',culture:'Soja',cycle_days:null});
    await h.api.load();assert.equal(h.api.names.includes('NEO780'),false);assert.equal(h.api.isExcluded('NEO 780'),true);
    assert.equal(h.F.cycleDays('Olimpo'),114);
    await h.api.save({variety_name:'NEO 780',culture:'Soja',cycle_days:110});
    assert.equal(h.api.rows.filter(row=>row.variety_name.replace(/\s/g,'')==='NEO780').length,1);
    assert.equal(h.F.cycleDays('NEO780'),110);
});
test('exclusão recusa outros perfis e preserva catálogo quando o banco falha',async()=>{
    for(const role of ['projetista','visualizador']){
        const h=setup({role});await h.api.load();await assert.rejects(h.api.archive(h.api.rows[0]),/Somente administradores/);assert.equal(h.writes(),0);
    }
    const h=setup();await h.api.load();h.conflict();await assert.rejects(h.api.archive(h.api.rows[0]),/cadastro mudou/);assert.equal(h.F.cycleDays('Olimpo'),114);assert.equal(h.api.isExcluded('Olimpo'),false);
});
test('listagem administrativa não cria cópia Soja de uma variedade de Milho',async()=>{
 const h=setup();await h.api.load();await h.api.save({variety_name:'DKB360 PRO3',culture:'Milho',cycle_days:125});
 let listed=h.api.entries().filter(row=>row.variety_name==='DKB360 PRO3');assert.equal(listed.length,1);assert.equal(listed[0].culture,'Milho');
 await h.api.load();listed=h.api.entries().filter(row=>row.variety_name==='DKB360 PRO3');assert.equal(listed.length,1);assert.equal(listed[0].culture,'Milho');
 await h.api.archive(h.api.rows.find(row=>row.variety_name==='DKB360 PRO3'));assert.equal(h.api.entries().some(row=>row.variety_name==='DKB360 PRO3'),false);
 assert.equal(h.api.entries(true).filter(row=>row.variety_name==='DKB360 PRO3').length,1);
});
test('legado sem cultura segue disponível e culturas reais distintas são preservadas',async()=>{
 const h=setup();await h.api.load();assert.equal(h.api.entries().find(row=>row.variety_name==='NEO780').culture,'Soja');
 await h.api.save({variety_name:'Nome compartilhado',culture:'Milho',cycle_days:125});await h.api.save({variety_name:'Nome compartilhado',culture:'Soja',cycle_days:110});
 assert.deepEqual(Array.from(h.api.entries().filter(row=>row.variety_name==='Nome compartilhado'),row=>row.culture).sort(),['Milho','Soja']);
});
