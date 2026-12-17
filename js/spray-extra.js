(function(root){
    'use strict';
    const O=root.SprayOperations;
    const escape=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
    const hectares=value=>`${Number(value||0).toLocaleString('pt-BR',{maximumFractionDigits:2})} ha`;
    const fungicideName=number=>`${number}º Fungicida`;
    const normalize=value=>String(value||'').trim().replace(/^([1-9]\d{0,5})\s*[º°ªo.]?\s+fungicida$/i,(_,number)=>fungicideName(number));
    let input,dialog,scope='';

    function syncActions(){
        for(const button of document.querySelectorAll('[data-spray-extra-add],[data-spray-extra-plan]')){
            const select=button.dataset.sprayExtraPlan&&document.getElementById(button.dataset.sprayExtraPlan);
            button.hidden=!input?.canEdit||!!(select&&!O.isPlannableKey(select.value));
            button.disabled=!!input?.pending;
            button.onclick=select?()=>openPlan(select.value):openCreate;
        }
    }
    function refresh(next){
        input=next;
        const state=input.state;
        const nextScope=JSON.stringify([state.currentTab,state.currentSubTab,state.currentAno,state.currentCultura,state.currentFazenda,state.currentGleba,input.canEdit]);
        if(nextScope!==scope){scope=nextScope;if(dialog?.open)dialog.close();}
        syncActions();
    }
    function openDialog(title,body,submitLabel,submit,footerAction=''){
        if(dialog?.open)return null;
        const view=document.createElement('dialog');dialog=view;
        view.className='spray-map-status-dialog spray-extra-dialog';
        view.setAttribute('aria-labelledby','spray-extra-title');
        const {currentCultura,currentAno}=input.state;
        view.innerHTML=`<form><h2 id="spray-extra-title">${escape(title)}</h2><p class="spray-extra-scope">Safra ${escape(currentAno)} · ${escape(currentCultura)}</p>${body}<p role="alert"></p><footer>${footerAction}<button type="button" data-extra-cancel>Cancelar</button><button type="submit" class="btn-primary">${escape(submitLabel)}</button></footer></form>`;
        document.body.appendChild(view);
        const form=view.querySelector('form'),cancel=form.querySelector('[data-extra-cancel]'),save=form.querySelector('[type="submit"]');
        let saving=false;
        const captured=scope;
        cancel.onclick=()=>view.close();
        view.addEventListener('cancel',event=>{if(saving)event.preventDefault();});
        view.addEventListener('close',()=>{view.remove();if(dialog===view)dialog=null;});
        form.onsubmit=async event=>{
            event.preventDefault();
            if(saving||captured!==scope||!input.canEdit||input.pending)return;
            const alert=form.querySelector('[role="alert"]');alert.textContent='';
            saving=true;save.disabled=true;cancel.disabled=true;form.inert=true;
            try{await submit(form);if(view.open)view.close();}
            catch(failure){alert.textContent=failure.message;}
            finally{saving=false;save.disabled=false;cancel.disabled=false;form.inert=false;}
        };
        return {view,form,save};
    }
    function openCreate(){
        if(!input?.canEdit||input.pending)return;
        const taken=new Set(input.catalog.map(column=>column.name.toLocaleLowerCase('pt-BR')));
        const presets=[];
        for(let number=5;presets.length<3;number++){
            const name=fungicideName(number);if(!taken.has(name.toLocaleLowerCase('pt-BR')))presets.push(name);
        }
        const modal=openDialog('Adicionar aplicação',
            `<label>Nome da aplicação<select name="preset">${presets.map(name=>`<option>${escape(name)}</option>`).join('')}<option value="">Outro nome</option></select></label><label data-extra-custom hidden>Nome personalizado<input name="name" maxlength="150" disabled></label><p>A aplicação aparece como uma nova coluna na tabela desta safra e cultura.</p>`,
            'Adicionar aplicação',async form=>{
                if(input.error)throw Error('Não foi possível carregar as novas aplicações. Recarregue os dados para tentar novamente.');
                const name=normalize(form.elements.preset.value||form.elements.name.value);
                if(!name)throw Error('Informe o nome da aplicação.');
                if(/^[1-4]º fungicida$/i.test(name))throw Error('Esse fungicida já faz parte do cronograma original.');
                if(taken.has(name.toLocaleLowerCase('pt-BR')))throw Error('Já existe uma nova aplicação com esse nome.');
                await input.create(name);
            });
        if(!modal)return;
        const {form,view}=modal;
        const custom=form.querySelector('[data-extra-custom]'),name=form.elements.name;
        form.elements.preset.onchange=()=>{
            const visible=!form.elements.preset.value;custom.hidden=!visible;name.disabled=!visible;name.required=visible;
            if(visible)name.focus();
        };
        view.showModal();
    }
    function openArchive(column){
        if(!input?.canEdit||input.pending||input.error||!input.catalog.some(item=>item.id===column.id))return;
        const modal=openDialog(`Remover ${column.name}?`,
            '<p>A coluna sairá da tabela e dos filtros. Os lançamentos já gravados ficarão preservados no histórico.</p>',
            'Remover aplicação',async()=>input.archive(column.id));
        modal?.view.showModal();
    }
    function openPlan(key,includeField){
        const isFourth=key==='fung4';
        if(!input?.canEdit||input.pending||!O.isPlannableKey(key)||(isFourth?input.fourthError:input.error))return;
        const column=isFourth?{name:'4º Fungicida'}:input.catalog.find(item=>O.extraKey(item.id)===key);if(!column)return;
        const enabled=new Set(input.features.filter(feature=>!feature.properties.OperationalArchived)
            .map(({properties:p})=>O.fieldKey(p.Fazenda,p.Campo)));
        const rows=isFourth?input.fourthRows:input.rows.filter(row=>row.extraId===column.id);
        const entries=new Map(rows.map(row=>[O.fieldKey(row.farm,row.field),row]));
        const selected=row=>!!(row&&!row.deleted&&!row.optional);
        const fields=input.fields.filter(field=>enabled.has(field.key)&&field.area>0&&(!isFourth||entries.has(field.key)))
            .sort((a,b)=>a.farm.localeCompare(b.farm,'pt-BR')||a.field.localeCompare(b.field,'pt-BR',{numeric:true}));
        const farm=input.state.currentFazenda,group=input.state.currentGleba;
        const area=field=>entries.get(field.key)?.area??field.area;
        const modal=openDialog(`Planejar talhões · ${column.name}`,
            `<p>${escape(farm&&farm!=='ALL'?farm:group&&group!=='ALL'?`Gleba ${group}`:'Talhões no mapa')}</p><fieldset><legend>Talhões da aplicação</legend><div class="spray-extra-field-list">${fields.map((field,index)=>{
                const row=entries.get(field.key),included=selected(row);
                const locked=included&&(row.started||O.isCompleted(row));
                return `<label><input type="checkbox" value="${index}"${included||field.key===includeField?' checked':''}${locked?' disabled':''}><span>${escape(field.field)} · ${escape(field.farm)}${locked?'<small>Execução registrada</small>':''}</span><strong>${hectares(area(field))}</strong></label>`;
            }).join('')||(isFourth?'<p>Nenhum talhão com plantio registrado disponível neste filtro.</p>':'<p>Nenhum talhão disponível no filtro atual.</p>')}</div></fieldset><p role="status" data-extra-area></p>`,
            'Salvar planejamento',async()=>{
                const changes=[];
                for(const check of checks){
                    const field=fields[Number(check.value)],row=entries.get(field.key);
                    if(check.checked===selected(row))continue;
                    changes.push(isFourth?{plantingId:row.plantingId,version:row.fourthPlanVersion??null,selected:check.checked}:
                        {farm:field.farm,field:field.field,version:row?.version??null,selected:check.checked});
                }
                if(isFourth)await input.saveFourthPlan(changes);else await input.savePlan(column.id,changes);
            },isFourth?'':'<button type="button" class="spray-extra-remove" data-extra-remove>Remover aplicação</button>');
        if(!modal)return;
        const {form,save,view}=modal,checks=[...form.querySelectorAll('input[type="checkbox"]')];
        function updateArea(){
            const selected=checks.filter(check=>check.checked).map(check=>fields[Number(check.value)]);
            form.querySelector('[data-extra-area]').textContent=`${selected.length} talhões · ${hectares(selected.reduce((sum,field)=>sum+area(field),0))}`;
        }
        save.disabled=!checks.length;form.onchange=updateArea;
        const remove=form.querySelector('[data-extra-remove]');if(remove)remove.onclick=()=>{view.close();openArchive(column);};
        updateArea();view.showModal();
    }
    root.SprayExtra=Object.freeze({refresh,syncActions,openPlan});
})(typeof window!=='undefined'?window:globalThis);
