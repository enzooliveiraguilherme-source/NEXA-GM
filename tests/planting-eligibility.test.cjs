const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function setup(){
 const window={portalAccessRole:'projetista',addEventListener(){},PlantingMaps:{varietyColor(){return '#009640';}}};
 const document={addEventListener(){},getElementById(){return null;},querySelectorAll(){return [];}};
 const context=vm.createContext({window,document,console});
 for(const file of ['js/planting-planning.js','app.js'])vm.runInContext(fs.readFileSync(file,'utf8'),context);
 const api=vm.runInContext('({state,PlanningManager,plantingProgressIncludes})',context);
 vm.runInContext('updateMapStylesAndKPIs=()=>{};updatePlanningBannerUI=()=>{};',context);
 const fields=[{properties:{Fazenda:'FE',Gleba:'G1',Campo:'A',Area:10}},{properties:{Fazenda:'FE',Gleba:'G1',Campo:'B',Area:20}}];
 Object.assign(api.state,{currentTab:'plantio',currentSubTab:'planejamento-plantio',currentAno:'2027',currentCultura:'Milho',currentFazenda:'FE',currentGleba:'G1',userRole:'editor',geojsonData:{features:fields}});
 const planning={},records={a:{status:'concluido',areaRealizada:10,dataPlantio:'2026-12-01'}};let writes=0;
 api.state.cloudStore={getPlanning:()=>planning,getRecords:()=>records,async savePlan(c,list){writes++;planning[api.PlanningManager.getKey(c.fazenda,c.ano,c.cultura,c.produto,c.gleba)]=[...list];}};
 return {...api,window,fields,records,writes:()=>writes};
}
test('seleção no planejamento alimenta andamento e reabilita sem alterar execução',async()=>{
 const h=setup(),before=JSON.stringify(h.records);assert.equal(h.window.PlantingEligibility.enabled(h.fields[0]),true);
 await h.window.PlantingEligibility.toggle(h.fields[0]);assert.equal(h.window.PlantingEligibility.enabled(h.fields[0]),false);
 assert.equal(h.plantingProgressIncludes(h.fields[0]),true);
 h.state.currentSubTab='mapa-plantio';assert.equal(h.plantingProgressIncludes(h.fields[0]),false);assert.equal(h.plantingProgressIncludes(h.fields[1]),true);
 h.state.currentSubTab='planejamento-plantio';await h.window.PlantingEligibility.toggle(h.fields[0]);assert.equal(h.window.PlantingEligibility.enabled(h.fields[0]),true);
 assert.equal(JSON.stringify(h.records),before);assert.equal(h.writes(),2);
});
test('seleção respeita safra, cultura, gleba e não filtra análises nem outros módulos',async()=>{
 const h=setup();await h.window.PlantingEligibility.toggle(h.fields[0]);h.state.currentSubTab='mapa-plantio';assert.equal(h.plantingProgressIncludes(h.fields[0]),false);
 for(const [key,value] of [['currentAno','2026'],['currentCultura','Soja']]){const old=h.state[key];h.state[key]=value;assert.equal(h.plantingProgressIncludes(h.fields[0]),true);h.state[key]=old;}
 h.state.currentGleba='ALL';assert.equal(h.plantingProgressIncludes(h.fields[0]),false);h.state.currentGleba='G1';
 for(const sub of ['variedades-plantadas','data-estimada-colheita']){h.state.currentSubTab=sub;assert.equal(h.plantingProgressIncludes(h.fields[0]),true);}
 h.state.currentTab='adubacao';assert.equal(h.plantingProgressIncludes(h.fields[0]),true);
});
test('visualizador e andamento não podem alterar habilitação',async()=>{
 const h=setup();h.state.userRole='viewer';await h.window.PlantingEligibility.toggle(h.fields[0]);h.state.userRole='editor';h.state.currentSubTab='mapa-plantio';await h.window.PlantingEligibility.toggle(h.fields[0]);assert.equal(h.writes(),0);
});
test('planejamento mostra habilitados azuis e desabilitados cinza tracejado',async()=>{
 const h=setup();h.state.plantingEligibilityMode=true;assert.equal(h.window.PlantingPlanning.style(h.state,h.fields[0]).fillColor,'#0284c7');await h.window.PlantingEligibility.toggle(h.fields[0]);assert.equal(h.window.PlantingPlanning.style(h.state,h.fields[0]).dashArray,'4 4');
});
test('nova seleção conserva exclusões antigas por gleba e as áreas de outras glebas',async()=>{
 const h=setup(),all=h.state.cloudStore.getPlanning();all[h.PlanningManager.getKey('FE','2027','Milho','Plantio','G1')]=['B'];
 const c={properties:{Fazenda:'FE',Gleba:'G2',Campo:'C',Area:30}};h.state.fieldData.features.push(c);
 assert.equal(h.window.PlantingEligibility.enabled(h.fields[0]),false);
 await h.window.PlantingEligibility.toggle(h.fields[1]);
 assert.equal(h.window.PlantingEligibility.enabled(h.fields[0]),false);assert.equal(h.window.PlantingEligibility.enabled(h.fields[1]),false);assert.equal(h.window.PlantingEligibility.enabled(c),true);
 h.state.currentSubTab='mapa-plantio';assert.equal(h.PlanningManager.isTalhaoPlanned('FE','B','2027','Milho','Plantio'),false);
});
test('falha ao salvar mantém habilitação e execução anteriores',async()=>{
 const h=setup(),before=JSON.stringify(h.records);h.state.cloudStore.savePlan=async()=>{throw Error('offline');};
 await assert.rejects(h.window.PlantingEligibility.toggle(h.fields[0]),/offline/);assert.equal(h.window.PlantingEligibility.enabled(h.fields[0]),true);assert.equal(JSON.stringify(h.records),before);
});
