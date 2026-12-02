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
    function color(variety, culture) { return root.PlantingMaps.varietyColor(variety, culture); }
    const enabled = feature => root.PlantingEligibility?.enabled(feature) !== false;
    function style(state,feature) {
        if(!enabled(feature)) return {color:'#64748b',weight:1,opacity:.6,fillColor:'#94a3b8',fillOpacity:.12,dashArray:'4 4'};
        if(state.plantingEligibilityMode) return {color:'#0369a1',weight:2,opacity:1,fillColor:'#0284c7',fillOpacity:.7,dashArray:null};
        const item=assignment(state,feature);
        return {color:'#1e293b',weight:1,opacity:1,fillColor:item ? color(item.variedadePlanejada, item.culturaPlanejada) : '#94a3b8',fillOpacity:item?.variedadePlanejada ? 1 : .16,dashArray:null};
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
        const editable=state.userRole==='editor' && ['admin','projetista'].includes(root.portalAccessRole);
        const selection=!!state.plantingEligibilityMode;
        legend.innerHTML='<h3><i class="fa-solid fa-seedling" aria-hidden="true"></i> Culturas e variedades</h3>'+[...groups.values()].sort((a,b)=>b.area-a.area).map(g=>`<div class="planting-map-legend-row"><i style="background:${color(g.variety, g.culture)}"></i><span>${esc(g.culture)}${g.variety ? ' · '+esc(g.variety) : ''}</span><b>${ha(g.area)}</b></div>`).join('')+`<p>Habilitados sem variedade definida: <strong>${ha(Math.max(0,enabledArea-planned))}</strong></p>`;
        if(summary){
            summary.classList.remove('hidden');
            summary.setAttribute('aria-label','Resumo do planejamento de plantio');
            summary.innerHTML=`<div class="planting-plan-panel"><header class="planting-plan-heading"><span class="planting-plan-icon"><i class="fa-solid fa-map-location-dot" aria-hidden="true"></i></span><div><span class="planting-plan-eyebrow">PLANEJAMENTO</span><strong>Planejamento de plantio</strong><small>Safra ${esc(season(state.currentAno))} · ${esc(state.currentCultura)}</small></div></header>${editable ? '<div class="planting-plan-modes" role="group" aria-label="Modo do planejamento"><button type="button" data-plan-mode="varieties" aria-pressed="'+!selection+'" class="'+(!selection?'active':'')+'"><i class="fa-solid fa-seedling" aria-hidden="true"></i> Culturas e variedades</button><button type="button" data-plan-mode="fields" aria-pressed="'+selection+'" class="'+(selection?'active':'')+'"><i class="fa-solid fa-draw-polygon" aria-hidden="true"></i> Selecionar talhões</button></div>' : ''}<div class="planting-plan-metrics"><div class="planting-plan-metric enabled"><span>Área habilitada</span><strong>${ha(enabledArea)}</strong><small>${enabledCount} talhões no andamento</small></div><div class="planting-plan-metric disabled"><span>Área desabilitada</span><strong>${ha(Math.max(0,total-enabledArea))}</strong><small>Fora do andamento</small></div></div><div class="planting-plan-help"><i class="fa-solid fa-circle-info" aria-hidden="true"></i><span>${selection ? 'Clique nos talhões para habilitar ou desabilitar. As alterações são salvas automaticamente.' : editable ? 'Clique em um talhão para escolher a cultura e a variedade previstas.' : 'Consulte no mapa as culturas, variedades e áreas planejadas.'}</span></div>${selection ? '<div class="planting-plan-key"><span><i class="enabled"></i> Habilitado</span><span><i class="disabled"></i> Desabilitado</span></div>' : ''}</div>`;
            summary.querySelectorAll('[data-plan-mode]').forEach(button=>button.onclick=()=>{
                state.plantingEligibilityMode=button.dataset.planMode==='fields';refresh(state,features);
                state.geojsonLayer?.eachLayer(layer=>{if(layer.feature)layer.setStyle(style(state,layer.feature));});
            });
        }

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
        const currentCulture=item?.culturaPlanejada || state.currentCultura;
        const cultures=[...new Set([...(root.SeedCycleCatalog?.cultures?.() || ['Soja','Milho','Feijão','Braquiária','Gergelim','Sorgo','Algodão','Crotalária']),...(state.culturas||[]),currentCulture])];
        dialog.innerHTML=`<form><div class="planning-form-heading"><span class="planting-plan-icon"><i class="fa-solid fa-seedling" aria-hidden="true"></i></span><div><small>PLANEJAMENTO</small><h2>Planejamento de plantio</h2></div></div><div class="planning-field-details"><strong>${esc(feature.properties.Campo)}</strong> · ${ha(feature.properties.Area)}<br>Safra ${esc(season(state.currentAno))} · Planejamento de ${esc(state.currentCultura)}</div><label>Cultura prevista<select name="culture" required>${cultures.map(c=>`<option value="${esc(c)}"${c===currentCulture ? ' selected' : ''}>${esc(c)}</option>`).join('')}<option value="__other__">Outra cultura…</option></select></label><label data-other-culture class="hidden" hidden>Nome da cultura<input name="otherCulture" maxlength="100" placeholder="Digite o nome da cultura"></label><label>Variedade prevista (opcional)<div class="planning-seed-combobox"><div class="planning-seed-input"><input name="variety" role="combobox" aria-autocomplete="list" aria-controls="planned-varieties" aria-expanded="false" autocomplete="off" placeholder="Digite ou selecione uma variedade" maxlength="80" value="${esc(item?.variedadePlanejada || '')}"><button type="button" data-seed-toggle aria-label="Mostrar variedades" aria-expanded="false"><i class="fa-solid fa-chevron-down" aria-hidden="true"></i></button></div><div id="planned-varieties" class="seed-suggestions hidden" role="listbox" aria-label="Variedades da cultura"></div></div></label><p>A variedade ficará salva para novos lançamentos da cultura prevista.</p><p role="status" class="planning-message"></p><footer><button type="button" data-close>Cancelar</button><button type="button" data-remove ${item?'':'hidden'}>Remover planejamento</button><button type="submit">Salvar planejamento</button></footer></form>`;
        dialog.querySelectorAll('label').forEach(label=>label.style.cssText='display:grid;gap:6px;margin:16px 0');
        dialog.querySelectorAll('input').forEach(input=>input.style.cssText='width:100%;box-sizing:border-box;padding:10px;border:1px solid #cbd5e1;border-radius:8px');
        document.body.append(dialog);dialog.querySelector('[data-close]').onclick=()=>dialog.close();dialog.addEventListener('close',()=>dialog.remove());
        const form=dialog.querySelector('form');let pending=false;
        const selectedCulture=()=>form.elements.culture.value==='__other__' ? form.elements.otherCulture.value : form.elements.culture.value;
        const list=dialog.querySelector('#planned-varieties'),input=form.elements.variety,toggle=dialog.querySelector('[data-seed-toggle]');
        const searchKey=value=>norm(value).normalize('NFD').replace(/[\u0300-\u036f\s]/g,'');
        const setOpen=value=>{list.classList.toggle('hidden',!value);input.setAttribute('aria-expanded',String(value));toggle.setAttribute('aria-expanded',String(value));};
        const updateVarieties=(filter='')=>{
            const names=varieties(state,selectedCulture()).filter(name=>searchKey(name).includes(searchKey(filter)));
            list.innerHTML=names.length ? names.map(name=>`<button type="button" class="seed-suggestion-item" role="option" data-variety="${esc(name)}">${esc(name)}</button>`).join('') : '<div class="seed-suggestions-empty">Nenhuma variedade encontrada. Digite um nome para cadastrar.</div>';
        };
        input.addEventListener('focus',()=>{updateVarieties();setOpen(true);});
        input.addEventListener('click',()=>{updateVarieties();setOpen(true);});
        input.addEventListener('input',()=>{updateVarieties(input.value);setOpen(true);});
        toggle.onclick=()=>{const opening=input.getAttribute('aria-expanded')!=='true';updateVarieties();setOpen(opening);};
        list.onclick=event=>{const option=event.target.closest?.('[data-variety]');if(option){input.value=option.dataset.variety;setOpen(false);}};
        input.addEventListener('keydown',event=>{if(event.key==='ArrowDown'){event.preventDefault();updateVarieties(input.value);setOpen(true);list.querySelector('[data-variety]')?.focus();}if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setOpen(false);}});
        list.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setOpen(false);input.focus();setOpen(false);}if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();const options=[...list.querySelectorAll('[data-variety]')],index=options.indexOf(event.target),next=event.key==='ArrowDown'?index+1:index-1;options[(next+options.length)%options.length]?.focus();}});
        dialog.addEventListener('click',event=>{if(!event.target.closest?.('.planning-seed-combobox'))setOpen(false);});
        form.elements.culture.addEventListener('change',()=>{
            const other=form.elements.culture.value==='__other__',label=dialog.querySelector('[data-other-culture]');label.hidden=!other;label.classList.toggle('hidden',!other);form.elements.otherCulture.required=other;
            form.elements.variety.value='';updateVarieties();
        });
        form.elements.otherCulture.addEventListener('input',()=>updateVarieties());updateVarieties();
        async function submit(remove){
            if(pending)return;pending=true;const buttons=[...dialog.querySelectorAll('button')];buttons.forEach(b=>b.disabled=true);
            try{await save(state,feature,selectedCulture(),form.elements.variety.value,remove);dialog.close();rerender();}
            catch(error){dialog.querySelector('.planning-message').textContent=error.message;}
            finally{pending=false;buttons.forEach(b=>b.disabled=false);}
        }
        form.onsubmit=e=>{e.preventDefault();submit(false);};dialog.querySelector('[data-remove]').onclick=()=>submit(true);dialog.showModal();
    }
    root.PlantingPlanning=Object.freeze({active,assignment,style,tooltip,refresh,save,open,varieties,scope});
})(typeof window!=='undefined'?window:globalThis);
