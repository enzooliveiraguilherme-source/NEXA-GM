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
        return plan(state,feature.properties.Fazenda)?.plannedFields.find(p => p.campo === feature.properties.Campo);
    }
    function color(culture) { return root.PlantingMaps.varietyColor(culture); }
    function style(state,feature) {
        const item=assignment(state,feature);
        return {color:'#1e293b',weight:1,opacity:1,fillColor:item ? color(item.culturaPlanejada) : '#94a3b8',fillOpacity:item ? .85 : .16,dashArray:null};
    }
    function tooltip(state,feature) {
        const p=feature.properties,item=assignment(state,feature);
        return `<div class="talhao-tooltip-inner"><div class="talhao-tooltip-title">${esc(p.Campo)} (${esc(p.Fazenda)})</div><div>Cultura planejada: <strong>${esc(item?.culturaPlanejada || 'Sem planejamento')}</strong></div><div>Variedade: <strong>${esc(item?.variedadePlanejada || 'N�o informada')}</strong></div><div>�rea: <strong>${ha(p.Area)}</strong></div></div>`;
    }
    function refresh(state,features) {
        const summary=document.getElementById('planting-map-summary'),legend=document.getElementById('planting-map-legend');
        summary?.classList.add('hidden');
        if(!legend)return;
        const groups=new Map();let total=0,planned=0;
        features.forEach(feature=>{
            const area=Number(feature.properties.Area)||0,item=assignment(state,feature);total+=area;
            if(!item)return;planned+=area;
            const key=JSON.stringify([item.culturaPlanejada,item.variedadePlanejada || '']);
            const value=groups.get(key)||{culture:item.culturaPlanejada,variety:item.variedadePlanejada,area:0};value.area+=area;groups.set(key,value);
        });
        legend.classList.remove('hidden');legend.onclick=null;
        legend.innerHTML='<h3>Planejamento de plantio</h3><p>�rea planejada: <strong>'+ha(planned)+'</strong></p>'+[...groups.values()].sort((a,b)=>b.area-a.area).map(g=>`<div class="planting-map-legend-row"><i style="background:${color(g.culture)}"></i><span>${esc(g.culture)}${g.variety ? ' � '+esc(g.variety) : ''}</span><b>${ha(g.area)}</b></div>`).join('')+`<p>Sem planejamento: <strong>${ha(Math.max(0,total-planned))}</strong></p><p>${state.userRole==='editor' ? 'Clique em um talh�o para definir a cultura e a variedade previstas.' : 'Clique em um talh�o para consultar o planejamento.'}</p>`;
    }
    async function save(state,feature,culture,variety,remove=false) {
        if(state.userRole!=='editor' || !['admin','projetista'].includes(root.portalAccessRole)) throw Error('Seu perfil n�o permite editar o planejamento.');
        const p=feature.properties;
        if(!remove && (!culture.trim() || culture.trim().length>100 || variety.trim().length>80))throw Error('Informe a cultura (at� 100 caracteres) e a variedade (at� 80).');
        const fields=(plan(state,p.Fazenda)?.plannedFields || []).filter(f=>f.campo!==p.Campo);
        if(!remove)fields.push({fazenda:p.Fazenda,campo:p.Campo,culturaPlanejada:culture.trim(),variedadePlanejada:variety.trim()});
        await state.cloudStore.savePlan({operationType:'plantio',fazenda:p.Fazenda,gleba:scope,ano:state.currentAno,cultura:state.currentCultura,produto:'Plantio'},fields);
    }
    function open(state,feature,rerender) {
        if(state.userRole!=='editor' || !['admin','projetista'].includes(root.portalAccessRole)) {
            const layer=state.geojsonLayer?.getLayers().find(l=>l.feature===feature);
            layer?.bindPopup(tooltip(state,feature)).openPopup();return;
        }
        document.getElementById('planting-planning-dialog')?.remove();
        const item=assignment(state,feature),dialog=document.createElement('dialog');dialog.id='planting-planning-dialog';dialog.className='operation-export-dialog';
        dialog.style.cssText='position:fixed;inset:0;margin:auto;width:min(440px,calc(100vw - 32px));max-height:90dvh;overflow:auto;';
        const cultures=[...new Set(['Soja','Milho','Gergelim','Braqui�ria',...(state.culturas||[])])];
        dialog.innerHTML=`<form><h2>Planejamento de plantio</h2><p>${esc(feature.properties.Campo)} � ${ha(feature.properties.Area)}</p><p>Safra ${esc(season(state.currentAno))} � Planejamento de ${esc(state.currentCultura)}</p><label>Cultura prevista<input name="culture" list="planned-cultures" required maxlength="100" value="${esc(item?.culturaPlanejada || state.currentCultura)}"></label><datalist id="planned-cultures">${cultures.map(c=>`<option value="${esc(c)}">`).join('')}</datalist><label>Variedade prevista (opcional)<input name="variety" maxlength="80" value="${esc(item?.variedadePlanejada || '')}"></label><p role="status" class="planning-message"></p><footer><button type="button" data-close>Cancelar</button><button type="button" data-remove ${item?'':'hidden'}>Remover planejamento</button><button type="submit">Salvar planejamento</button></footer></form>`;
        dialog.querySelectorAll('label').forEach(label=>label.style.cssText='display:grid;gap:6px;margin:16px 0');
        dialog.querySelectorAll('input').forEach(input=>input.style.cssText='width:100%;box-sizing:border-box;padding:10px;border:1px solid #cbd5e1;border-radius:8px');
        document.body.append(dialog);dialog.querySelector('[data-close]').onclick=()=>dialog.close();dialog.addEventListener('close',()=>dialog.remove());
        const form=dialog.querySelector('form');let pending=false;
        async function submit(remove){
            if(pending)return;pending=true;const buttons=[...dialog.querySelectorAll('button')];buttons.forEach(b=>b.disabled=true);
            try{await save(state,feature,form.elements.culture.value,form.elements.variety.value,remove);dialog.close();rerender();}
            catch(error){dialog.querySelector('.planning-message').textContent=error.message;}
            finally{pending=false;buttons.forEach(b=>b.disabled=false);}
        }
        form.onsubmit=e=>{e.preventDefault();submit(false);};dialog.querySelector('[data-remove]').onclick=()=>submit(true);dialog.showModal();
    }
    root.PlantingPlanning=Object.freeze({active,assignment,style,tooltip,refresh,save,open,scope});
})(typeof window!=='undefined'?window:globalThis);
