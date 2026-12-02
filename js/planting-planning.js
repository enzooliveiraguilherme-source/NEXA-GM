(function(root){
    'use strict';
    const scope = 'PLANEJAMENTO_VISUAL';
    const active = state => state.currentTab === 'plantio' && state.currentSubTab === 'planejamento-plantio';
    const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const ha = value => Number(value || 0).toLocaleString('pt-BR',{maximumFractionDigits:2}) + ' ha';
    const season = value => /^\d{4}$/.test(String(value)) ? `${String(Number(value)-1).slice(-2)}/${String(value).slice(-2)}` : value;
    const norm = value => String(value || '').trim().toLocaleLowerCase('pt-BR');
    function plan(state, farm) {
        return state.cloudStore?.getPlanDetails?.().find(p => p.operationType === 'plantio' && p.fazenda === farm && p.gleba === scope && String(p.ano) === String(state.currentAno) && norm(p.cultura) === norm(state.currentCultura));
    }
    function assignment(state, feature) {
        return plan(state,feature.properties.Fazenda)?.plannedFields.find(p => p.campo === feature.properties.Campo && p.culturaPlanejada);
    }
    function varieties(state, culture) {
        const names = new Map();
        const add = name => { const clean=String(name || '').trim().replace(/\s+/g,' '); if(clean && !root.SeedCycleCatalog?.isExcluded(clean,culture)) names.set(norm(clean),clean); };
        (root.SeedCycleCatalog?.rows || []).filter(row=>!row.archived && norm(row.culture)===norm(culture)).forEach(row=>add(row.variety_name));
        Object.values(state.cloudStore?.getRecords() || {}).filter(row=>(row.operationType==='plantio' || row.produto==='Plantio') && norm(row.cultura)===norm(culture)).forEach(row=>add(row.variedadeSemente));
        (state.cloudStore?.getPlanDetails?.() || []).filter(row=>row.operationType==='plantio' && row.gleba===scope).forEach(row=>(row.plannedFields || []).filter(field=>norm(field.culturaPlanejada)===norm(culture)).forEach(field=>add(field.variedadePlanejada)));
        (state.cloudStore?.getPlanDetails?.() || []).filter(row=>row.operationType==='plantio' && row.gleba===scope).forEach(row=>(row.plannedFields || []).forEach(field=>(field.variedadesCadastradas || []).filter(item=>norm(item.culture)===norm(culture)).forEach(item=>add(item.name))));
        return [...names.values()].sort((a,b)=>a.localeCompare(b,'pt-BR'));
    }
    function color(culture) { return root.PlantingMaps.varietyColor(culture); }
    const enabled = feature => root.PlantingEligibility?.enabled(feature) !== false;
    function style(state,feature) {
        if(!enabled(feature)) return {color:'#64748b',weight:1,opacity:.6,fillColor:'#94a3b8',fillOpacity:.12,dashArray:'4 4'};
        if(state.plantingEligibilityMode) return {color:'#0369a1',weight:2,opacity:1,fillColor:'#0284c7',fillOpacity:.7,dashArray:null};
        const item=assignment(state,feature);
        return {color:'#1e293b',weight:1,opacity:1,fillColor:item ? color(item.culturaPlanejada) : '#94a3b8',fillOpacity:item ? .85 : .16,dashArray:null};
    }
    function tooltip(state,feature) {
        const p=feature.properties,item=assignment(state,feature);
        return `<div class="talhao-tooltip-inner"><div class="talhao-tooltip-title">${esc(p.Campo)} (${esc(p.Fazenda)})</div><div>Cultura planejada: <strong>${esc(item?.culturaPlanejada || 'Sem planejamento')}</strong></div><div>Variedade: <strong>${esc(item?.variedadePlanejada || 'Não informada')}</strong></div><div>Área: <strong>${ha(p.Area)}</strong></div></div>`;
    }
    function refresh(state,features) {
        const summary=document.getElementById('planting-map-summary'),legend=document.getElementById('planting-map-legend');
        summary?.classList.add('hidden');
        if(!legend)return;
        const groups=new Map();let total=0,planned=0,enabledArea=0,enabledCount=0;
        features.forEach(feature=>{
            const area=Number(feature.properties.Area)||0,item=assignment(state,feature);total+=area;
            if(!enabled(feature))return;enabledArea+=area;enabledCount++;
            if(!item)return;planned+=area;
            const key=JSON.stringify([item.culturaPlanejada,item.variedadePlanejada || '']);
            const value=groups.get(key)||{culture:item.culturaPlanejada,variety:item.variedadePlanejada,area:0};value.area+=area;groups.set(key,value);
        });
        legend.classList.remove('hidden');legend.onclick=null;
        legend.innerHTML='<h3>Planejamento de plantio</h3><p>Área planejada: <strong>'+ha(planned)+'</strong></p>'+[...groups.values()].sort((a,b)=>b.area-a.area).map(g=>`<div class="planting-map-legend-row"><i style="background:${color(g.culture)}"></i><span>${esc(g.culture)}${g.variety ? ' · '+esc(g.variety) : ''}</span><b>${ha(g.area)}</b></div>`).join('')+`<p>Sem planejamento: <strong>${ha(Math.max(0,total-planned))}</strong></p><p>${state.userRole==='editor' ? 'Clique em um talhão para definir a cultura e a variedade previstas.' : 'Clique em um talhão para consultar o planejamento.'}</p>`;
        const controls=document.createElement('div');
        controls.innerHTML=`<p><strong>Habilitados no andamento: ${enabledCount} talhões · ${ha(enabledArea)}</strong></p><p>Desabilitados: ${ha(Math.max(0,total-enabledArea))}. Os lançamentos existentes ficam preservados.</p>`;
        if(state.userRole==='editor' && ['admin','projetista'].includes(root.portalAccessRole)){
            const button=document.createElement('button');button.type='button';button.className='operation-export-trigger';
            button.textContent=state.plantingEligibilityMode ? 'Concluir seleção de talhões' : 'Habilitar / desabilitar talhões';
            button.setAttribute('aria-pressed',String(!!state.plantingEligibilityMode));
            button.onclick=()=>{state.plantingEligibilityMode=!state.plantingEligibilityMode;refresh(state,features);state.geojsonLayer?.eachLayer(layer=>{if(layer.feature)layer.setStyle(style(state,layer.feature));});};
            controls.append(button);
            if(state.plantingEligibilityMode){const hint=document.createElement('p');hint.textContent='Clique no talhão: azul habilitado; cinza desabilitado. A seleção é salva automaticamente para esta safra e cultura.';controls.append(hint);}
        }
        legend.prepend(controls);
    }
    async function save(state,feature,culture,variety,remove=false) {
        if(state.userRole!=='editor' || !['admin','projetista'].includes(root.portalAccessRole)) throw Error('Seu perfil não permite editar o planejamento.');
        const p=feature.properties;
        if(!remove && (!culture.trim() || culture.trim().length>100 || variety.trim().length>80))throw Error('Informe a cultura (até 100 caracteres) e a variedade (até 80).');
        const existingFields=plan(state,p.Fazenda)?.plannedFields || [];
        const previous=existingFields.find(field=>field.campo===p.Campo);
        const savedVarieties=[...(previous?.variedadesCadastradas || [])];
        const remember=(culture,name)=>{if(name?.trim() && !savedVarieties.some(item=>norm(item.culture)===norm(culture) && norm(item.name)===norm(name)))savedVarieties.push({culture:culture.trim(),name:name.trim()});};
        if(previous?.culturaPlanejada)remember(previous.culturaPlanejada,previous.variedadePlanejada);
        if(!remove)remember(culture,variety);
        const fields=existingFields.filter(f=>f.campo!==p.Campo);
        if(!remove || savedVarieties.length)fields.push({fazenda:p.Fazenda,campo:p.Campo,culturaPlanejada:remove?'':culture.trim(),variedadePlanejada:remove?'':variety.trim(),variedadesCadastradas:savedVarieties});
        await state.cloudStore.savePlan({operationType:'plantio',fazenda:p.Fazenda,gleba:scope,ano:state.currentAno,cultura:state.currentCultura,produto:'Plantio'},fields);
    }
    function open(state,feature,rerender) {
        if(state.plantingEligibilityMode && state.userRole==='editor' && ['admin','projetista'].includes(root.portalAccessRole)){
            if(state.plantingEligibilityPending)return;
            state.plantingEligibilityPending=true;
            Promise.resolve(root.PlantingEligibility?.toggle(feature)).then(rerender).catch(error=>root.alert(error.message)).finally(()=>{state.plantingEligibilityPending=false;});return;
        }
        if(state.userRole!=='editor' || !['admin','projetista'].includes(root.portalAccessRole)) {
            const layer=state.geojsonLayer?.getLayers().find(l=>l.feature===feature);
            layer?.bindPopup(tooltip(state,feature)).openPopup();return;
        }
        document.getElementById('planting-planning-dialog')?.remove();
        const item=assignment(state,feature),dialog=document.createElement('dialog');dialog.id='planting-planning-dialog';dialog.className='operation-export-dialog';
        dialog.style.cssText='position:fixed;inset:0;margin:auto;width:min(440px,calc(100vw - 32px));max-height:90dvh;overflow:auto;';
        const cultures=[...new Set(['Soja','Milho','Gergelim','Braquiária',...(state.culturas||[])])];
        dialog.innerHTML=`<form><h2>Planejamento de plantio</h2><p>${esc(feature.properties.Campo)} · ${ha(feature.properties.Area)}</p><p>Safra ${esc(season(state.currentAno))} · Planejamento de ${esc(state.currentCultura)}</p><label>Cultura prevista<input name="culture" list="planned-cultures" required maxlength="100" value="${esc(item?.culturaPlanejada || state.currentCultura)}"></label><datalist id="planned-cultures">${cultures.map(c=>`<option value="${esc(c)}">`).join('')}</datalist><label>Variedade prevista (opcional)<input name="variety" list="planned-varieties" placeholder="Digite ou selecione uma variedade" maxlength="80" value="${esc(item?.variedadePlanejada || '')}"></label><datalist id="planned-varieties"></datalist><p>A variedade ficará salva para novos lançamentos da cultura prevista.</p><p role="status" class="planning-message"></p><footer><button type="button" data-close>Cancelar</button><button type="button" data-remove ${item?'':'hidden'}>Remover planejamento</button><button type="submit">Salvar planejamento</button></footer></form>`;
        dialog.querySelectorAll('label').forEach(label=>label.style.cssText='display:grid;gap:6px;margin:16px 0');
        dialog.querySelectorAll('input').forEach(input=>input.style.cssText='width:100%;box-sizing:border-box;padding:10px;border:1px solid #cbd5e1;border-radius:8px');
        document.body.append(dialog);dialog.querySelector('[data-close]').onclick=()=>dialog.close();dialog.addEventListener('close',()=>dialog.remove());
        const form=dialog.querySelector('form');let pending=false;
        const updateVarieties=()=>{dialog.querySelector('#planned-varieties').innerHTML=varieties(state,form.elements.culture.value).map(name=>`<option value="${esc(name)}"></option>`).join('');};
        form.elements.culture.addEventListener('input',updateVarieties);updateVarieties();
        async function submit(remove){
            if(pending)return;pending=true;const buttons=[...dialog.querySelectorAll('button')];buttons.forEach(b=>b.disabled=true);
            try{await save(state,feature,form.elements.culture.value,form.elements.variety.value,remove);dialog.close();rerender();}
            catch(error){dialog.querySelector('.planning-message').textContent=error.message;}
            finally{pending=false;buttons.forEach(b=>b.disabled=false);}
        }
        form.onsubmit=e=>{e.preventDefault();submit(false);};dialog.querySelector('[data-remove]').onclick=()=>submit(true);dialog.showModal();
    }
    root.PlantingPlanning=Object.freeze({active,assignment,style,tooltip,refresh,save,open,varieties,scope});
})(typeof window!=='undefined'?window:globalThis);
