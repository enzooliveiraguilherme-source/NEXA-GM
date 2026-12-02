const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const PlantingForecast = require('../js/planting-forecast.js');

const feature = (name, extra = {}) => ({
    type: 'Feature',
    properties: { Fazenda: 'FE', Campo: name, Area: 100, Variedade: 'Olimpo', ...extra },
    geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] }
});

function loadApp() {
    const context = vm.createContext({ window: {}, document: { addEventListener() {} }, console });
    vm.runInContext(fs.readFileSync(require.resolve('../app.js'), 'utf8'), context);
    return vm.runInContext('({ state, contextualFieldData })', context);
}

test('MapOnlyContexts limita o talhão ao tab, safra e cultura declarados', () => {
    const { state } = loadApp();
    const scoped = feature('FE 01', { MapOnlyContexts: [
        { operationType: 'plantio', ano: '2026', cultura: 'Soja' }
    ] });
    state.fieldData = { type: 'FeatureCollection', features: [scoped] };
    state.currentTab = 'plantio'; state.currentAno = '2026'; state.currentCultura = 'Soja';
    assert.deepEqual(state.geojsonData.features.map(f => f.properties.Campo), ['FE 01']);
    state.currentTab = 'adubacao'; state.currentCultura = 'Soja';
    assert.equal(state.geojsonData.features.length, 0);
    state.currentTab = 'plantio'; state.currentAno = '2027';
    assert.equal(state.geojsonData.features.length, 0);
});

test('MapContexts hidden esconde somente no contexto correspondente', () => {
    const { state } = loadApp();
    const scoped = feature('FE 02', { MapContexts: [
        { operationType: 'plantio', ano: '2026', cultura: 'Soja', hidden: true }
    ] });
    state.fieldData = { type: 'FeatureCollection', features: [scoped] };
    state.currentTab = 'plantio'; state.currentAno = '2026'; state.currentCultura = 'Soja';
    assert.equal(state.geojsonData.features.length, 0);
    state.currentAno = '2027';
    assert.equal(state.geojsonData.features.length, 1);
    state.currentTab = 'adubacao'; state.currentAno = '2026';
    assert.equal(state.geojsonData.features.length, 1);
});

test('geometria e área contextual são cópias e não alteram o cadastro original', () => {
    const { state } = loadApp();
    const original = feature('FE 03', { MapContexts: [{
        operationType: 'plantio', ano: '2026', cultura: 'Soja', area: 42,
        geometry: { type: 'Point', coordinates: [12, 34] }
    }] });
    const originalGeometry = original.geometry;
    state.fieldData = { type: 'FeatureCollection', features: [original] };
    state.currentTab = 'plantio'; state.currentAno = '2026'; state.currentCultura = 'Soja';
    const contextual = state.geojsonData.features[0];
    assert.equal(contextual.properties.Area, 42);
    assert.deepEqual(JSON.parse(JSON.stringify(contextual.geometry)), { type: 'Point', coordinates: [12, 34] });
    assert.notEqual(contextual, original);
    assert.equal(original.properties.Area, 100);
    assert.equal(original.geometry, originalGeometry);
    assert.equal(original.geometry.type, 'Polygon');
});

test('getter geojsonData atualiza ao trocar tab, safra e cultura e mantém fazendas sem escopo', () => {
    const { state } = loadApp();
    const fe = feature('FE 04', { MapContexts: [{ operationType: 'plantio', ano: '2026', cultura: 'Soja', area: 55, geometry: { type: 'Point', coordinates: [1, 2] } }] });
    const pa = feature('PA 01', { Fazenda: 'PA', MapContexts: [{ operationType: 'plantio', ano: '2026', cultura: 'Soja', area: 75, geometry: { type: 'Point', coordinates: [3, 4] } }] });
    const unrestricted = feature('FE 05');
    state.geojsonData = { type: 'FeatureCollection', features: [fe, pa, unrestricted] };
    const originalFeatures = state.fieldData.features.slice();
    state.currentTab = 'plantio'; state.currentAno = '2026'; state.currentCultura = 'Soja';
    assert.deepEqual(state.geojsonData.features.map(f => f.properties.Campo), ['FE 04', 'PA 01', 'FE 05']);
    assert.deepEqual(state.geojsonData.features.map(f => f.properties.Area), [55, 75, 100]);
    state.currentAno = '2027';
    assert.deepEqual(state.geojsonData.features.map(f => f.properties.Campo), ['FE 04', 'PA 01', 'FE 05']);
    assert.deepEqual(state.geojsonData.features.map(f => f.properties.Area), [100, 100, 100]);
    state.currentAno = '2026'; state.currentCultura = 'Milho';
    assert.deepEqual(state.geojsonData.features.map(f => f.properties.Campo), ['FE 04', 'PA 01', 'FE 05']);
    assert.deepEqual(state.geojsonData.features.map(f => f.properties.Area), [55, 75, 100]);
    state.currentTab = 'adubacao'; state.currentCultura = 'Soja';
    assert.deepEqual(state.geojsonData.features.map(f => f.properties.Campo), ['FE 04', 'PA 01', 'FE 05']);
    assert.deepEqual(state.geojsonData.features.map(f => f.properties.Area), [100, 100, 100]);
    assert.deepEqual(state.fieldData.features, originalFeatures);
});

test('snapshot do relatório de plantio usa geojsonData contextual e preserva variedade/data da execução', () => {
    const context = vm.createContext({ window: { PlantingForecast, portalAccessRole: 'projetista', featureMatchesFilters: () => true },
        document: { addEventListener() {} }, console });
    vm.runInContext(fs.readFileSync(require.resolve('../app.js'), 'utf8'), context);
    vm.runInContext(fs.readFileSync(require.resolve('../js/planting-maps.js'), 'utf8'), context);
    vm.runInContext(fs.readFileSync(require.resolve('../js/planting-report.js'), 'utf8'), context);
    const { state } = vm.runInContext('({ state })', context);
    const original = feature('FE 06', { MapContexts: [{ operationType: 'plantio', ano: '2026', cultura: 'Soja', area: 42,
        geometry: { type: 'Point', coordinates: [12, 34] } }] });
    state.fieldData = { type: 'FeatureCollection', features: [original] };
    state.currentTab = 'plantio'; state.currentSubTab = 'data-estimada-colheita';
    state.currentAno = '2026'; state.currentCultura = 'Soja'; state.currentFazenda = 'ALL'; state.currentGleba = 'ALL';
    state.userRole = 'editor';
    state.cloudStore = { getRecords: () => ({ planted: { operationType: 'plantio', fazenda: 'FE', campo: 'FE 06', ano: '2026',
        cultura: 'Soja', status: 'concluido', areaRealizada: 40, variedadeSemente: 'Olimpo', dataPlantio: '2026-10-09' } }) };
    context.window.portalAccessRole = 'projetista';
    const report = vm.runInContext('window.PlantingReport', context).snapshot(state);
    assert.equal(report.rows.length, 1);
    assert.equal(report.rows[0].totalArea, 42);
    assert.equal(report.rows[0].variety, 'Olimpo');
    assert.equal(report.rows[0].plantingDate, '2026-10-09');
    assert.equal(report.rows[0].estimatedDate, '2027-01-31');
    assert.equal(original.properties.Area, 100);
    assert.equal(original.properties.Variedade, 'Olimpo');
    assert.equal(state.cloudStore.getRecords().planted.dataPlantio, '2026-10-09');
});
test('restauração por cultura preserva limites novos de milho e outras operações',()=>{
 const {state}=loadApp();const old=feature('FH 3/4',{Fazenda:'FEAR',MapOnlyContexts:[{operationType:'plantio',ano:'2026'},{operationType:'plantio',ano:'2027',cultureScope:'Soja'}]});
 const current=feature('FH 01 02 03 04',{Fazenda:'FEAR',MapContexts:[{operationType:'plantio',ano:'2027',cultureScope:'Soja',hidden:true}]});
 const common=feature('FEAR 3B',{Fazenda:'FEAR',MapContexts:[{operationType:'plantio',ano:'2027',area:86.25,geometry:{type:'Point',coordinates:[1,2]}},{operationType:'plantio',ano:'2027',cultureScope:'Soja',area:65.06,geometry:{type:'Point',coordinates:[3,4]}}]});
 state.fieldData={type:'FeatureCollection',features:[old,current,common]};state.currentTab='plantio';state.currentAno='2027';state.currentCultura='Soja';
 assert.deepEqual(state.geojsonData.features.map(f=>f.properties.Campo),['FH 3/4','FEAR 3B']);assert.equal(state.geojsonData.features[1].properties.Area,65.06);
 state.currentCultura='Milho';assert.deepEqual(state.geojsonData.features.map(f=>f.properties.Campo),['FH 01 02 03 04','FEAR 3B']);assert.equal(state.geojsonData.features[1].properties.Area,86.25);
 state.currentTab='pulverizacao';state.currentCultura='Soja';assert.deepEqual(state.geojsonData.features.map(f=>f.properties.Campo),['FH 01 02 03 04','FEAR 3B']);
 assert.equal(state.fieldData.features[2].properties.Area,100);
});
test('FPER mantém as partes antigas com datas e variedades diferentes em soja',()=>{
 const {state}=loadApp();const base={Fazenda:'FPER',MapOnlyContexts:[{operationType:'plantio',ano:'2027',cultureScope:'Soja'}]};
 state.fieldData={type:'FeatureCollection',features:[feature('TL 01/02 (107,7 ha)',{...base,Area:107.7}),feature('TL 01/02 (140,29 ha)',{...base,Area:140.29}),feature('FPER 01 02',{Fazenda:'FPER',Area:247.88,MapContexts:[{operationType:'plantio',ano:'2027',cultureScope:'Soja',hidden:true}]})]};
 state.currentTab='plantio';state.currentAno='2027';state.currentCultura='Soja';assert.equal(state.geojsonData.features.length,2);assert.equal(state.geojsonData.features[0].properties.Area,107.7);
 state.currentCultura='Milho';assert.equal(state.geojsonData.features.length,1);assert.equal(state.geojsonData.features[0].properties.Campo,'FPER 01 02');
});
