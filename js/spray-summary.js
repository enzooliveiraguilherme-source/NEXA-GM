(function(root){
    'use strict';
    const O=root.SprayOperations||(typeof require==='function'?require('./spray-operations.js'):null);
    const S=root.SpraySchedule||(typeof require==='function'?require('./spray-schedule.js'):null);
    const colors=Object.freeze({applied:'#06b200',in_progress:'#ffa000',not_applied:'#ed3036',excluded:'#94a3b8',loading:'#cbd5df'});
    const harvestColors=Object.freeze({...colors,applied:colors.in_progress,in_progress:'#fff176',not_applied:colors.applied});
    const colorsFor=key=>key==='preharvest'?harvestColors:colors;
    const labels=Object.freeze({applied:'Aplicado',in_progress:'Em andamento',not_applied:'Não aplicado',excluded:'Fora do planejamento',loading:'Carregando aplicações…'});
    const harvestLabels=Object.freeze({...labels,applied:'Executado',in_progress:'Nos próximos 7 dias'});
    const harvestNote='Amarelo indica talhões marcados como “Em andamento” ou com previsão de hoje até 7 dias à frente.';
    const labelsFor=key=>key==='preharvest'?harvestLabels:labels;
    const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const num=value=>Number(value||0).toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2});
    const ha=value=>num(value)+' ha';
    const count=value=>`${value} ${value===1?'aplicação':'aplicações'}`;
    const pct=value=>Number(value||0).toLocaleString('pt-BR',{minimumFractionDigits:1,maximumFractionDigits:1})+'%';
    const active=state=>state?.currentTab==='pulverizacao'&&state.currentSubTab==='resumo-aplicacao';
    const canExport=state=>['admin','projetista'].includes(root.portalAccessRole)&&state?.userRole==='editor';
    const eligible=row=>!row.deleted&&!row.optional;
    // Nomes de apresentação do resumo; não altera o cadastro de fazendas.
    const farmDisplayNames=Object.freeze({FE:'Fazenda Esperança',FBLA:'Fazenda Beleza',FBAG:'Fazenda Barra Grande',
        FSTV:'Fazenda Santa Vitória',FPAR:'Fazenda Paraiso',FEAR:'Fazenda Encanto do Araguaia',
        FPER:'Fazenda Perdizes',FSAL:'Fazenda São Luis'});
    function classify(row,current=S.today()){
        if(O.isCompleted(row))return 'applied';
        if(row.started)return 'in_progress';
        if(row.stage==='preharvest' && row.planned>=current && row.planned<=S.addDays(current,7))return 'in_progress';
        return 'not_applied';
    }
    function fieldStatus(rows,current=S.today()){
        const statuses=rows.filter(eligible).map(row=>classify(row,current));
        if(!statuses.length)return 'not_applied';
        if(statuses.every(status=>status==='applied'))return 'applied';
        return statuses.includes('in_progress')?'in_progress':'not_applied';
    }
    function summarize(rows,current=S.today()){
        const buckets=Object.fromEntries(['applied','in_progress','not_applied'].map(key=>[key,{area:0,count:0}]));
        for(const row of rows.filter(eligible)){
            const status=classify(row,current),area=Math.max(0,Number(row.area)||0);
            buckets[status].area+=area;buckets[status].count++;
        }
        const plannedArea=['applied','in_progress','not_applied'].reduce((sum,key)=>sum+buckets[key].area,0);
        return {buckets,plannedArea,appliedArea:buckets.applied.area,progress:plannedArea?100*buckets.applied.area/plannedArea:0};
    }
    function applicationOptions(rows,catalog){
        return O.applicationOptions(rows.filter(row=>eligible(row)||row.stage==='fung4'),catalog).filter(option=>!['all','fungicide','insecticide'].includes(option.key));
    }
    function scopeDetails(state,farms=root.portalFarms||[]){
        const farm=state?.currentFazenda,gleba=state?.currentGleba;
        const code=farm&&farm!=='ALL'?farm:gleba&&gleba!=='ALL'?gleba:null;
        if(!code)return {scope:'Todas as fazendas',scopeName:'Todas as fazendas'};
        const registered=farms.find(item=>item.code===code);
        const name=farmDisplayNames[code]||registered?.name||'Fazenda '+code;
        return {scope:code,scopeName:/^fazenda\b/i.test(name)?name:'Fazenda '+name};
    }
    function build(features,rows,application,current=S.today()){
        const selected=rows.filter(row=>eligible(row)&&O.applicationKey(row)===application);
        const byField=new Map();
        for(const row of selected){const key=O.fieldKey(row.farm,row.field);if(!byField.has(key))byField.set(key,[]);byField.get(key).push(row);}
        const seen=new Set(),fields=[];
        for(const feature of features){const p=feature.properties||{},key=O.fieldKey(p.Fazenda,p.Campo);if(seen.has(key)||p.OperationalArchived)continue;seen.add(key);
            const fieldRows=byField.get(key)||[];
            fields.push({feature,status:O.isPlannableKey(application)&&!fieldRows.length?'excluded':fieldStatus(fieldRows,current),rows:fieldRows});}
        const scoped=selected.filter(row=>seen.has(O.fieldKey(row.farm,row.field)));
        return {rows:scoped,fields,totals:summarize(scoped,current),application,current};
    }
    let state,input={features:[],rows:[],loading:true,error:'',pending:false},application='',context='',revision=0,busy=false,collapsed=false;
    const el=id=>typeof document!=='undefined'?document.getElementById('spray-summary-'+id):null;
    let model=build([],[],'');
    const selectedFields=new Set();
    let selectionScope='',editDialog=null;
    const writable=()=>active(state)&&canExport(state)&&!input.loading&&!input.error&&!input.pending;
    function clearSelection(){selectedFields.clear();if(editDialog?.open)editDialog.close();editDialog=null;selectionUI();}
    function selectionUI(){
        if(typeof document==='undefined')return;
        el('selection')?.remove();
    }
    function selectFeature(feature,event){
        if(!writable())return false;
        const p=feature.properties||{},key=O.fieldKey(p.Fazenda,p.Campo);
        const rows=model.fields.find(field=>O.fieldKey(field.feature.properties.Fazenda,field.feature.properties.Campo)===key)?.rows||[];
        if(!rows.length){
            if(O.isPlannableKey(application))root.SprayExtra?.openPlan(application,key);
            else root.alert?.('Este talhão não tem a aplicação selecionada. Cadastre-a na tabela.');
            return true;
        }
        const multiple=state.shiftPressed||event?.shiftKey||event?.originalEvent?.shiftKey;
        if(multiple){if(selectedFields.has(key))selectedFields.delete(key);else selectedFields.add(key);selectionUI();repaint();return true;}
        selectedFields.clear();
        selectedFields.add(key);selectionUI();repaint();openEditor();return true;
    }
    function contextFeature(feature,event){
        if(!active(state))return false;
        event?.originalEvent?.preventDefault?.();
        event?.originalEvent?.stopPropagation?.();
        if(!writable())return true;
        if(!selectedFields.size)return selectFeature(feature,{});
        openEditor();return true;
    }
    function openEditor(){
        if(!writable()||!selectedFields.size)return;
        const rows=model.rows.filter(row=>selectedFields.has(row.fieldKey||O.fieldKey(row.farm,row.field)));
        if(!rows.length)return;
        editDialog?.remove();const dialog=document.createElement('dialog');editDialog=dialog;
        dialog.className='spray-map-status-dialog';
        const label=applicationOptions(input.rows,input.catalog).find(option=>option.key===application)?.label||application;
        dialog.classList.add('spray-planting-editor');
        dialog.setAttribute('aria-labelledby','spray-editor-title');
        const unique=values=>[...new Set(values.filter(Boolean))].join(', ')||'—';
        const info=[['Fazenda',unique(rows.map(row=>row.farm))],['Talhão',unique(rows.map(row=>row.field))],['Safra',({'2026':'25/26','2027':'26/27'}[state.currentAno]||state.currentAno)],['Cultura',state.currentCultura],['Área da aplicação',ha(rows.reduce((sum,row)=>sum+Number(row.area||0),0))]];
        dialog.innerHTML=`<form class="adubacao-modal-card"><header class="modal-header"><div><span class="modal-tag">PULVERIZAÇÃO</span><h3 id="spray-editor-title">${escape(label)}</h3></div><button type="button" data-close aria-label="Fechar">×</button></header><div class="modal-body"><div class="talhao-cadastral-card">${info.map(([name,value])=>`<div class="cadastral-col"><span class="cadastral-lbl">${escape(name)}</span><strong class="cadastral-val">${escape(value)}</strong></div>`).join('')}</div><p>Edite a aplicação selecionada no filtro.</p><input type="hidden" name="status"><div class="status-cards-row">${[['applied','green','Aplicado'],['in_progress','orange','Em andamento'],['not_applied','red','Não aplicado']].map(([value,color,name])=>`<button type="button" class="status-card" data-spray-status="${value}" aria-pressed="false"><span class="status-card-icon icon-circle-${color}">●</span><strong>${name}</strong></button>`).join('')}</div><div data-operation-details></div><label>Data de início ou aplicação<input name="date" type="date" max="${S.today()}"></label><p role="alert" aria-live="assertive"></p></div><footer class="modal-footer"><button type="button" data-cancel>Cancelar</button><button type="submit" class="btn-primary">Salvar alterações</button></footer></form>`;
        document.body.appendChild(dialog);const form=dialog.querySelector('form'),status=form.elements.namedItem('status'),date=form.elements.namedItem('date');
        const original=rows.length===1?rows[0]:null;
        if(original){
            form.querySelector('[data-operation-details]').innerHTML=`<label>Data planejada<input name="planned" type="date" value="${escape(original.planned||'')}"></label>`;
        }
        if(!original){
            const display=value=>value?value.split('-').reverse().join('/'):'Sem data planejada';
            const dates=[...new Set(rows.map(row=>row.planned||''))];
            form.querySelector('[data-operation-details]').innerHTML=dates.length===1
                ?`<p><strong>Data planejada:</strong> ${escape(display(dates[0]))}</p>`
                :`<div><strong>Datas planejadas por talhão:</strong>${rows.map(row=>`<p>${escape(row.farm)} / ${escape(row.field)}: <strong>${escape(display(row.planned))}</strong></p>`).join('')}</div>`;
        }
        const statuses=new Set(rows.map(row=>classify(row)));status.value=statuses.size===1?[...statuses][0]:'not_applied';
        function sync(){date.disabled=false;date.required=status.value==='in_progress';if(status.value==='in_progress'&&!date.value)date.value=S.today();}
        const dates=[...new Set(rows.map(row=>row.actual||row.started||'').filter(Boolean))];if(dates.length===1)date.value=dates[0];
        const updateCards=()=>dialog.querySelectorAll('[data-spray-status]').forEach(button=>{const chosen=button.dataset.sprayStatus===status.value;button.classList.toggle('active',chosen);button.setAttribute('aria-pressed',String(chosen));});
        status.onchange=()=>{sync();updateCards();};
        dialog.querySelectorAll('[data-spray-status]').forEach(button=>button.onclick=()=>{status.value=button.dataset.sprayStatus;sync();updateCards();});
        sync();updateCards();dialog.querySelector('[data-cancel]').onclick=()=>dialog.close();dialog.querySelector('[data-close]').onclick=()=>dialog.close();
        const captured=selectionScope,chosen=application,keys=rows.map(row=>row.key);
        form.onsubmit=async event=>{event.preventDefault();if(!writable()||captured!==selectionScope||chosen!==application)return;
            const buttons=[...dialog.querySelectorAll('button,input,select')];buttons.forEach(button=>button.disabled=true);
            const changes=original?Object.fromEntries(['planned'].filter(name=>String(original[name]??'')!==form.elements.namedItem(name).value).map(name=>[name,form.elements.namedItem(name).value])):{};
            try{await root.SprayControl.saveMapStatus(keys,chosen,status.value,date.value,changes);dialog.close();clearSelection();repaint();}
            catch(error){form.querySelector('[role="alert"]').textContent=error.message;}
            finally{buttons.forEach(button=>button.disabled=false);date.disabled=false;}
        };
        dialog.addEventListener('close',()=>{dialog.remove();if(editDialog===dialog)editDialog=null;});dialog.showModal();
    }
    function repaint(){state?.geojsonLayer?.eachLayer(layer=>{if(layer.feature)layer.setStyle(style(layer.feature));});}
    function chooseApplication(key){application=key;clearSelection();revision++;update();repaint();root.SprayExtra?.syncActions();}
    function update(){
        const options=applicationOptions(input.rows,input.catalog),select=el('application');
        if(!options.some(option=>option.key===application))application=options.find(option=>option.key==='post1')?.key||options[0]?.key||'';
        if(select){select.innerHTML=options.map(option=>`<option value="${escape(option.key)}">${escape(option.label)}</option>`).join('')||'<option value="">Sem aplicações</option>';select.value=application;select.disabled=input.loading||!!input.error||input.pending;select.onchange=()=>chooseApplication(select.value);}
        model=build(input.features,input.rows,application);
        const name=options.find(option=>option.key===application)?.label||'Selecione uma aplicação';
        const {scopeName}=scopeDetails(state);
        if(el('title'))el('title').textContent='Resumo · '+name;
        if(el('scope'))el('scope').textContent=scopeName;
        const dashboard=el('dashboard');dashboard?.classList.toggle('hidden',!active(state));dashboard?.classList.toggle('collapsed',collapsed);
        const toggle=el('toggle');if(toggle){toggle.setAttribute('aria-expanded',String(!collapsed));toggle.setAttribute('aria-label',collapsed?'Expandir resumo':'Recolher resumo');toggle.onclick=()=>{collapsed=!collapsed;update();};}
        const button=el('export');if(button){button.hidden=!canExport(state);button.disabled=busy||input.loading||!!input.error||input.pending||!model.totals.plannedArea;button.onclick=()=>download();}
        const host=el('content');if(!host)return;
        if(input.loading||input.error){host.innerHTML=`<p class="spray-map-message" role="status">${escape(input.error||'Carregando aplicações…')}</p>`;return;}
        const t=model.totals,labels=labelsFor(application),colors=colorsFor(application);
        const cards=[['ÁREA TOTAL',ha(t.plannedArea),'Área total da aplicação'],['ÁREA APLICADA',ha(t.appliedArea),'Execução confirmada'],['PROGRESSO',pct(t.progress),ha(Math.max(0,t.plannedArea-t.appliedArea))+' restantes']];
        host.innerHTML=`<div class="kpi-cards-grid" ${application==='preharvest'?'style="--spray-applied:'+colors.applied+'"':''}>${cards.map(([title,value,sub],i)=>`<div class="kpi-card card-${i===0?'planejada':i===1?'realizada':'progresso'}"><div class="kpi-data"><span class="kpi-title">${title}</span><strong class="kpi-value">${value}</strong><span class="kpi-subtitle">${sub}</span></div></div>`).join('')}</div>`+
            `<div class="progress-bar-section"><div class="progress-bar-label-row"><span>Andamento da aplicação</span><strong>${pct(t.progress)} aplicado</strong></div><div class="segmented-progress-track" role="progressbar" aria-label="Área aplicada" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${t.progress.toFixed(2)}">${['applied','in_progress','not_applied'].map(key=>`<div class="progress-segment" style="width:${t.plannedArea?100*t.buckets[key].area/t.plannedArea:0}%;background:${colors[key]}"></div>`).join('')}</div></div>`+
            `<div class="status-summary-grid">${['applied','in_progress','not_applied'].map(key=>`<div class="status-pill"><div class="status-pill-header"><span class="status-dot" style="background:${colors[key]}"></span><strong>${labels[key]}</strong></div><span class="status-ha">${ha(t.buckets[key].area)}</span><span class="status-count">${count(t.buckets[key].count)}</span></div>`).join('')}</div>`+
            `<p class="spray-map-note">${input.pending?'Aguardando confirmação das alterações da tabela. ':''}${application==='preharvest'?harvestNote:O.isPlannableKey(application)?'Cinza indica talhões fora do planejamento e da área total.':'Não aplicado: sem início ou conclusão registrados, inclusive aplicações futuras ou sem data.'}</p>`;
    }
    function refresh(nextState,data){
        state=nextState;input=data;
        const nextScope=JSON.stringify([state.currentTab,state.currentSubTab,state.currentAno,state.currentCultura,state.currentFazenda,state.currentGleba,root.portalAccessRole,state.userRole]);
        if(selectionScope!==nextScope){selectionScope=nextScope;clearSelection();}
        if(!canExport(state))clearSelection();
        const key=JSON.stringify([state.currentAno,state.currentCultura,state.currentFazenda,state.currentGleba,S.today(),data.rows,data.loading,data.error,data.pending]);
        if(key!==context){context=key;revision++;}
        update();selectionUI();
    }
    function style(feature){
        const p=feature.properties||{},key=O.fieldKey(p.Fazenda,p.Campo);
        const status=input.loading||input.error?'loading':model.fields.find(row=>O.fieldKey(row.feature.properties.Fazenda,row.feature.properties.Campo)===key)?.status||'not_applied';
        return {color:selectedFields.has(key)?'#00bfff':'#283b50',weight:selectedFields.has(key)?4:.9,fillColor:colorsFor(application)[status],fillOpacity:['loading','excluded'].includes(status)?.18:.95,opacity:1};
    }
    function popup(feature){
        const p=feature.properties||{},field=model.fields.find(row=>row.feature.properties.Fazenda===p.Fazenda&&row.feature.properties.Campo===p.Campo);
        const status=input.loading||input.error?'loading':field?.status||'not_applied';
        return `<div class="spray-map-popup"><strong>${escape(p.Campo)} · ${escape(p.Fazenda)}</strong><p>${escape(input.loading?'Carregando aplicações…':input.error||labelsFor(application)[status])}</p>${field?.rows.map(row=>`<div>${escape(row.name)} · ${ha(row.area)}${row.actual?' · '+escape(row.actual.split('-').reverse().join('/')):''}</div>`).join('')||''}</div>`;
    }
    function snapshot(){
        if(!active(state)||!canExport(state))throw Error('Abra Andamento da Aplicação no modo Editor para exportar.');
        if(input.loading||input.error||input.pending)throw Error(input.error||'Aguarde a confirmação dos dados da tabela antes de exportar.');
        update();if(!model.totals.plannedArea)throw Error('Não há área programada para esta aplicação.');
        const {scope,scopeName}=scopeDetails(state);
        const applicationLabel=applicationOptions(input.rows,input.catalog).find(option=>option.key===application)?.label||application;
        const now=new Date();return structuredClone({...model,applicationLabel,scope,scopeName,
            year:String(state.currentAno),culture:state.currentCultura,issued:now.toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo',hour12:false}),
            isoDate:S.today(now),satellite:!document.querySelector?.('input[name="basemap"][value="blank"]')?.checked});
    }
    const slug=value=>String(value).normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-zA-Z0-9]+/g,'-').replace(/^-|-$/g,'').toLowerCase();
    const filename=data=>`resumo-aplicacao-${slug(data.applicationLabel)}-${slug(data.scope)}-${slug(data.culture)}-${data.year}-${data.isoDate}.pdf`;
    function text(ctx,value,x,y,size=22,color='#102c4d',bold=false,max=1100){
        ctx.fillStyle=color;ctx.font=`${bold?700:400} ${size}px "Century Gothic", Arial, sans-serif`;let label=String(value);
        while(label.length&&ctx.measureText(label).width>max)label=label.slice(0,-1);if(label!==String(value))label=label.slice(0,-1)+'…';ctx.fillText(label,x,y);
    }
    function box(ctx,x,y,w,h,color,r=16){ctx.fillStyle=color;ctx.beginPath();ctx.roundRect(x,y,w,h,r);ctx.fill();}
    async function render(data){
        const labels=labelsFor(data.application),colors=colorsFor(data.application);
        if(!root.OperationExport?.drawMap||!root.PlantingReport?.pdfFromImages)throw Error('Atualize a página para carregar o gerador de PDF.');
        if(document.fonts)await document.fonts.ready;
        const canvas=document.createElement('canvas');canvas.width=1240;canvas.height=1754;const ctx=canvas.getContext('2d'),t=data.totals;
        ctx.fillStyle='#f3f7fa';ctx.fillRect(0,0,1240,1754);box(ctx,0,0,1240,178,'white',0);box(ctx,0,174,1240,4,'#eb7825',0);
        try{const logo=await new Promise((resolve,reject)=>{const image=new Image(),timer=setTimeout(()=>reject(Error('Logo indisponível')),5000);image.onload=()=>{clearTimeout(timer);resolve(image);};image.onerror=()=>{clearTimeout(timer);reject(Error('Logo indisponível'));};image.src='apoio/GP Michels.jpg';});ctx.drawImage(logo,logo.naturalWidth*.07,logo.naturalHeight*.27,logo.naturalWidth*.89,logo.naturalHeight*.46,52,42,202,104);}catch{}
        ctx.textAlign='center';text(ctx,'Resumo de aplicação - '+data.applicationLabel,720,65,28,'#607086',true,850);text(ctx,data.scopeName,720,123,40,'#102c4d',true,850);ctx.textAlign='left';
        text(ctx,'Cultura: '+data.culture,64,218,20,'#607086',false,320);ctx.textAlign='center';text(ctx,'Ano / Safra: '+data.year,620,218,23,'#102c4d',true,350);ctx.textAlign='right';text(ctx,'Atualizado em '+data.isoDate.split('-').reverse().join('/'),1176,218,18,'#607086');ctx.textAlign='left';
        const cards=[['ÁREA TOTAL',ha(t.plannedArea),'Área total da aplicação','#347c99'],['ÁREA APLICADA',ha(t.appliedArea),'Realizado até o momento',colors.applied],['PROGRESSO',pct(t.progress),ha(Math.max(0,t.plannedArea-t.appliedArea))+' restantes','#b68135']];
        cards.forEach(([title,value,sub,color],i)=>{const x=64+i*379;box(ctx,x,260,354,164,'white');box(ctx,x,260,354,6,color,0);text(ctx,title,x+22,300,20,color,true,310);text(ctx,value,x+22,356,38,'#102c4d',true,310);text(ctx,sub,x+22,394,18,'#607086',false,310);});
        box(ctx,64,445,1112,12,colors.not_applied,6);let x=64;
        for(const key of ['applied','in_progress','not_applied']){const w=t.plannedArea?1112*t.buckets[key].area/t.plannedArea:0;if(w)box(ctx,x,445,w,12,colors[key],0);x+=w;}
        const fields=data.fields.filter(row=>row.rows.length).map(row=>({feature:row.feature,color:colors[row.status]}));
        const missing=await root.OperationExport.drawMap(ctx,{fields,satellite:data.satellite},{x:64,y:483,w:1112,h:900});
        ['applied','in_progress','not_applied'].forEach((key,i)=>{const x=64+i*379,b=t.buckets[key];box(ctx,x,1407,354,116,'white');box(ctx,x+20,1428,20,20,colors[key],4);text(ctx,labels[key],x+54,1447,22,'#102c4d',true,275);text(ctx,ha(b.area),x+20,1480,25,'#102c4d',true,314);text(ctx,count(b.count),x+20,1506,18,'#607086',false,314);});
        if(data.application==='preharvest')text(ctx,harvestNote,64,1570,17,'#607086');
        else {
        text(ctx,'Não aplicado: sem início ou conclusão registrados.',64,1570,18,'#607086');
        text(ctx,'Inclui aplicações futuras, sem data ou sem registro de execução.',64,1605,18,'#607086');
        text(ctx,'Em andamento considera a área da aplicação, sem estimar execução parcial.',64,1640,18,'#607086');
        }
        if(missing)text(ctx,'Parte do satélite não carregou; talhões e totais preservados.',64,1675,17,'#607086');
        text(ctx,'NEXA | Emitido em '+data.issued,64,1710,18,'#607086');
        const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.92));if(!blob)throw Error('Não foi possível gerar o mapa.');
        const bytes=new Uint8Array(await blob.arrayBuffer());canvas.width=1;canvas.height=1;return {blob:root.PlantingReport.pdfFromImages([bytes]),pageCount:1};
    }
    async function download(){
        if(busy)return;const status=el('export-status');
        try{const data=snapshot(),request=revision;busy=true;update();if(status)status.textContent='Preparando mapa PDF…';const result=await render(data);
            if(request!==revision||!active(state)||!canExport(state)||input.pending)throw Error('Os dados ou filtros mudaram. Gere o resumo novamente.');
            const url=URL.createObjectURL(result.blob),link=document.createElement('a');link.href=url;link.download=filename(data);document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
            if(status)status.textContent='PDF de 1 página gerado.';
        }catch(error){if(status)status.textContent=error.message;}finally{busy=false;update();}
    }
    root.addEventListener?.('geoportal:operation-change',()=>{if(!active(state))clearSelection();});
    root.addEventListener?.('keydown',event=>{
        if(event.key==='Escape'&&active(state)&&selectedFields.size){if(editDialog?.open)event.preventDefault();root.getSelection?.()?.removeAllRanges();clearSelection();repaint();}
    },true);
    const api=Object.freeze({colors,labels,classify,fieldStatus,summarize,applicationOptions,scopeDetails,build,active,refresh,style,popup,selectFeature,contextFeature,chooseApplication,snapshot,filename,render,download});
    if(typeof module!=='undefined'&&module.exports)module.exports=api;root.SpraySummary=api;
})(typeof window!=='undefined'?window:globalThis);
