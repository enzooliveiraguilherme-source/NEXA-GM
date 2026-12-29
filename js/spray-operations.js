(function (root) {
    'use strict';
    const S = root.SpraySchedule, F = root.PlantingForecast;
    const independentSteps=Object.freeze([
        Object.freeze({id:'pre',name:'Pré-emergente',short:'Pré-emergente'}),
        Object.freeze({id:'boro',name:'Boro',short:'Boro'}),
        Object.freeze({id:'desiccation',name:'Dessecação pré-plantio',short:'Dessecação pré-plantio'}),
        Object.freeze({id:'preharvest',name:'Dessecação pré-colheita',short:'Dessecação pré-colheita'})
    ]);
    const isIndependent=stage=>independentSteps.some(step=>step.id===stage);
    const independentKey=(farm,field,year,culture,stage)=>'independent:'+JSON.stringify([farm,field,year,culture,stage]);
    const fieldKey = (farm, field) => JSON.stringify([farm, field]);
    const extraKey = id => 'extra:' + id;
    const isExtraKey = key => typeof key === 'string' && key.startsWith('extra:');
    const isPlannableKey = key => key === 'fung4' || isExtraKey(key);
    const rowKey = row => row.plantingId ? `${row.plantingId}:${row.stage}` : isIndependent(row.stage)?independentKey(row.farm,row.field,row.year,row.culture,row.stage):row.id;
    const isCompleted = row => !!(row.actual || row.completedWithoutDate);
    // Calculated dates are a reference, not a confirmed work plan.
    function tableStatus(row, current = S.today()) {
        if (isCompleted(row)) return 'completed';
        if (row.started) return 'in_progress';
        if (row.optional) return 'unplanned';
        if (row.planned && row.planned < current) return 'overdue';
        if (row.planned && !row.autoDate) return 'planned';
        return 'unplanned';
    }
    function quickUpdate(row, choice, value, field, current = S.today()) {
        const next = {...row};
        if (!['completed','in_progress','planned','overdue','unplanned'].includes(choice)) throw Error('Escolha uma legenda.');
        if (choice !== 'unplanned' && (choice !== 'completed' || value) && S.time(value) === null) throw Error('Informe uma data válida.');
        if (choice === 'completed') {
            next.actual = value || null;
            next.completedWithoutDate = !value;
            if (next.started && value && next.started > value) throw Error('A conclusão não pode ser anterior ao início.');
        } else {
            next.actual = null; next.completedWithoutDate = false;
            next.started = choice === 'in_progress' ? value : null;
            if (choice === 'planned' || choice === 'overdue') {
                if (choice === 'planned' && value < current) throw Error('Essa data já venceu. Escolha Atrasada (vermelho) ou ajuste a data.');
                if (choice === 'overdue' && value >= current) throw Error('Uma aplicação atrasada precisa ter uma data anterior a hoje.');
                next.planned = value; next.autoDate = false;
            }
            if (choice === 'unplanned') {
                // Linked stages resume their calculated forecast; independent stages become empty.
                if (!row.plantingId && !isIndependent(row.stage) && !row.extraId) throw Error('Aplicações adicionais precisam de uma data planejada.');
                next.planned = row.plantingId ? row.planned : null;
                next.autoDate = !!row.plantingId;
            }
        }
        validate(next, field, current);
        return next;
    }
    const status = (planned, actual, current = S.today(), completedWithoutDate = false) => actual || completedWithoutDate ? 'completed' : !planned?'unplanned':
        planned < current ? 'overdue' : (S.time(planned) - S.time(current)) / 86400000 <= 2 ? 'attention' : 'scheduled';
    function build(features, plantingRecords, schedules, saved, context, current = S.today()) {
        const planting = new Map(plantingRecords.filter(row => row.operationType === 'plantio' || row.produto === 'Plantio')
            .map(row => [F.key(row.fazenda, row.campo, row.ano, row.cultura), row]));
        const scheduleIndex = new Map(schedules.map(row => [row.plantingId, row]));
        const metadata = new Map(saved.filter(row => row.plantingId).map(row => [rowKey(row), row]));
        const independentMetadata=new Map(saved.filter(row=>isIndependent(row.stage)).map(row=>[rowKey(row),row]));
        const fields = new Map(), applications = [];
        for (const feature of features) {
            const p = feature.properties || {}, key = fieldKey(p.Fazenda, p.Campo);
            if (fields.has(key)) continue;
            const record = planting.get(F.key(p.Fazenda, p.Campo, context.year, context.culture));
            const projected = F.project(feature, record, context.culture);
            const field = { key, farm: p.Fazenda, field: p.Campo, area: Number(p.Area) || 0,
                culture: context.culture, year: context.year, plantingId: record?.id || null,
                plantingDate: projected.plantingDate, plantedArea: projected.plantedArea, variety: record?.variedadeSemente || '' };
            fields.set(key, field);
            for(const step of independentSteps){
                const id=independentKey(field.farm,field.field,context.year,context.culture,step.id),extra=independentMetadata.get(id)||{};
                applications.push({...extra,key:id,plantingId:null,stage:step.id,independent:true,
                    farm:field.farm,field:field.field,fieldKey:key,year:context.year,culture:context.culture,
                    name:step.name,area:extra.area??field.area,planned:extra.planned||null,actual:extra.actual||null,
                    unplanned:!extra.planned&&!extra.actual&&!extra.started&&!extra.completedWithoutDate,autoDate:false,provisional:false,
                    product:extra.product||'',dose:extra.dose??null,doseUnit:extra.doseUnit||'L/ha',responsible:extra.responsible||'',notes:extra.notes||'',
                    status:status(extra.planned,extra.actual,current,extra.completedWithoutDate)});
            }
            if (!record?.id || !projected.planted || !projected.plantingDate) continue;
            const schedule = scheduleIndex.get(record.id) || { actuals: {}, fourth: false };
            let base = projected.plantingDate, provisional = false;
            const fourthMetadata = metadata.get(`${record.id}:fung4`);
            const fourthPlan = context.fourthPlan?.get(record.id);
            const fourthExecuted = !!(schedule.actuals.fung4 || fourthMetadata?.started || isCompleted(fourthMetadata || {}));
            const fourth = fourthExecuted || (fourthPlan?.included ?? (schedule.fourth || !!fourthMetadata));
            for (const step of S.steps) {
                const extra = metadata.get(`${record.id}:${step.id}`) || {};
                const optional = step.id === 'fung4' && !fourth;
                const planned = extra.planned || S.addDays(base, step.days), actual = schedule.actuals[step.id] || null;
                applications.push({ ...extra, key: `${record.id}:${step.id}`, plantingId: record.id, stage: step.id,
                    farm: field.farm, field: field.field, fieldKey: key, culture: context.culture, year: context.year,
                    name: step.name, area: extra.area ?? projected.plantedArea, planned, actual,
                    autoDate: !extra.planned, provisional: !actual && provisional, optional,
                    ...(step.id==='fung4'&&fourthPlan?{fourthPlanVersion:fourthPlan.version,plannedOut:optional&&!fourthPlan.included}:{}),
                    scheduleVersion: schedule.version ?? null, plantingDate: projected.plantingDate,
                    product: extra.product || '', dose: extra.dose ?? null, doseUnit: extra.doseUnit || 'L/ha',
                    responsible: extra.responsible || '', notes: extra.notes || '', status: optional ? 'optional' : status(planned, actual, current,extra.completedWithoutDate) });
                base = actual || planned; provisional = !actual;
            }
        }
        for (const row of saved.filter(row => !row.plantingId&&!isIndependent(row.stage))) {
            if (row.year !== context.year || row.culture !== context.culture || !fields.has(fieldKey(row.farm, row.field))) continue;
            applications.push({ ...row, key: row.id, fieldKey: fieldKey(row.farm, row.field), status: status(row.planned, row.actual, current,row.completedWithoutDate) });
        }
        return { fields: [...fields.values()], applications };
    }
    const normalize = value => F.normalize(value);
    function applicationKey(row) { return row.extraId ? extraKey(row.extraId) : row.stage || 'manual:' + normalize(row.name); }
    function matchesApplication(row, value) {
        if (!value || value === 'all') return true;
        if (value === 'fungicide') return /^fung/.test(row.stage || '') || /FUNGIC/.test(normalize(row.name));
        if (value === 'insecticide') return /INSETIC|INSECTIC/.test(normalize(row.name));
        return applicationKey(row) === value;
    }
    function applicationOptions(rows, catalog = []) {
        const unique = new Map();
        for (const row of rows) if(!row.extraId)unique.set(applicationKey(row), row.name);
        const extras = new Map(catalog.map(column=>[extraKey(column.id),column.name]));
        for(const row of rows)if(row.extraId&&!extras.has(applicationKey(row)))extras.set(applicationKey(row),row.name);
        return [{ key:'all', label:'Todas' }, { key:'fungicide', label:'Fungicidas' }, { key:'insecticide', label:'Inseticidas' },
            ...[...unique].sort(([a], [b]) => {
                const order=[...independentSteps.filter(step=>step.id!=='preharvest'),...S.steps,{id:'preharvest'}],ai=order.findIndex(step=>step.id===a),bi=order.findIndex(step=>step.id===b);
                return (ai<0?99:ai)-(bi<0?99:bi)||a.localeCompare(b,'pt-BR');
            }).map(([key,label])=>({key,label})), ...[...extras].map(([key,label])=>({key,label}))];
    }
    function matrix(rows,catalog) {
        const columns=applicationOptions(rows,catalog).filter(option=>!['all','fungicide','insecticide'].includes(option.key));
        const fields=new Map();
        for(const row of rows){
            if(!fields.has(row.fieldKey))fields.set(row.fieldKey,{key:row.fieldKey,farm:row.farm,field:row.field,cells:new Map()});
            const cells=fields.get(row.fieldKey).cells,key=applicationKey(row);
            if(!cells.has(key))cells.set(key,[]);
            cells.get(key).push(row);
        }
        return {columns,rows:[...fields.values()]};
    }
    function filter(rows, filters = {}) {
        const query = normalize(filters.search);
        return rows.filter(row => (filters.deleted ? row.deleted : !row.deleted) &&
            (!filters.farm || row.farm === filters.farm) && (!filters.field || row.fieldKey === filters.field) &&
            (!filters.status || (filters.table ? tableStatus(row) : row.status) === filters.status) && (!filters.from || row.planned >= filters.from) &&
            matchesApplication(row, filters.application) &&
            (!filters.to || row.planned <= filters.to) && (!query || normalize([row.farm, row.field, row.culture, row.name, row.product, row.responsible, row.notes].join(' ')).includes(query)));
    }
    function sort(rows, column = 'planned', direction = 1) {
        return [...rows].sort((a, b) => direction * (['area', 'dose'].includes(column) ? Number(a[column] || 0) - Number(b[column] || 0) :
            String(a[column] || '').localeCompare(String(b[column] || ''), 'pt-BR', { numeric: true })) || a.key.localeCompare(b.key));
    }
    function summarize(rows) {
        const active = rows.filter(row => !row.deleted && !row.optional && !row.unplanned);
        return { total: active.length, completed: active.filter(isCompleted).length,
            pending: active.filter(row => !isCompleted(row)).length, overdue: active.filter(row => row.status === 'overdue').length,
            attention: active.filter(row => row.status === 'attention').length,
            scheduled: active.filter(row => row.status === 'scheduled').length,
            plannedArea: active.reduce((total, row) => total + Number(row.area), 0),
            appliedArea: active.reduce((total, row) => total + (isCompleted(row) ? Number(row.area) : 0), 0) };
    }
    function mapStatus(rows, key) {
        const apps = rows.filter(row => row.fieldKey === key && !row.deleted && !row.optional && !row.unplanned);
        if (!apps.length) return 'empty';
        if (apps.every(isCompleted)) return 'completed';
        if (apps.some(row => row.status === 'overdue')) return 'pending';
        if (apps.some(row => row.status === 'attention')) return 'attention';
        if(apps.every(row=>isCompleted(row)||(row.extraId&&row.status==='unplanned')))return 'extra_undated';
        return 'scheduled';
    }
    function areaSummary(rows) {
        const active=rows.filter(row=>!row.deleted&&!row.optional&&!row.unplanned),totals=summarize(active);
        const overdue=active.filter(row=>!isCompleted(row)&&row.status==='overdue');
        const onTime=active.filter(row=>!isCompleted(row)&&['scheduled','attention'].includes(row.status));
        const attention=onTime.filter(row=>row.status==='attention');
        const area=items=>items.reduce((sum,row)=>sum+Number(row.area),0);
        const undated=active.filter(row=>row.extraId&&!isCompleted(row)&&row.status==='unplanned');
        return {...totals,overdueArea:area(overdue),onTimeArea:area(onTime),attentionArea:area(attention),
            ...(undated.length?{extraUndatedArea:area(undated),extraUndatedCount:undated.length}:{}),
            onTimeCount:onTime.length,progress:totals.plannedArea?100*totals.appliedArea/totals.plannedArea:0};
    }
    function dashboardSummary(rows, fields = [], current = S.today()) {
        const scoped=rows.filter(row=>!row.deleted&&!row.optional);
        const fieldKeys=new Set(scoped.map(row=>row.fieldKey)),fieldIndex=new Map(fields.map(field=>[field.key,field]));
        const area=row=>Number.isFinite(Number(row?.area))?Math.max(0,Number(row.area)):0;
        const active=scoped.filter(row=>isCompleted(row)||row.started||row.planned||row.extraId);
        const buckets=Object.fromEntries(['completed','in_progress','planned','overdue','calculated'].map(key=>[key,{count:0,area:0}]));
        for(const row of active){
            const status=tableStatus(row,current);
            const key=status==='unplanned'?(row.extraId&&!row.planned?'extra_undated':'calculated'):status;
            const bucket=buckets[key]??={count:0,area:0};bucket.count++;bucket.area+=area(row);
        }
        const totalArea=active.reduce((sum,row)=>sum+area(row),0),appliedArea=buckets.completed.area;
        const stages=applicationOptions(active).filter(option=>!['all','fungicide','insecticide'].includes(option.key)).map(option=>{
            const items=active.filter(row=>applicationKey(row)===option.key),total=items.reduce((sum,row)=>sum+area(row),0),applied=items.filter(isCompleted).reduce((sum,row)=>sum+area(row),0);
            return {...option,totalArea:total,appliedArea:applied,count:items.length,completed:items.filter(isCompleted).length,progress:total?100*applied/total:null};
        });
        const due=active.filter(row=>!isCompleted(row)&&!row.started&&row.planned&&row.planned<=S.addDays(current,7))
            .sort((a,b)=>String(a.planned).localeCompare(String(b.planned))||String(a.field||'').localeCompare(String(b.field||''),'pt-BR',{numeric:true}));
        return {fieldCount:fieldKeys.size,fieldArea:[...fieldKeys].reduce((sum,key)=>sum+area(fieldIndex.get(key)),0),
            totalArea,appliedArea,runningArea:buckets.in_progress.area,overdueArea:buckets.overdue.area,
            progress:totalArea?100*appliedArea/totalArea:null,count:active.length,buckets,
            unplannedCount:scoped.length-active.length,stages,upcoming:due.slice(0,5),dueCount:due.length};
    }
    function validate(row, field, current = S.today()) {
        if (!field || row.farm !== field.farm || row.field !== field.field) throw Error('Escolha um talhão cadastrado.');
        if (!String(row.name || '').trim()) throw Error('Informe a aplicação.');
        // A previsão não limita a conclusão: a data realizada pode antecipar qualquer etapa.
        const needsPlan = !row.extraId && !isIndependent(row.stage) && !isCompleted(row);
        if ((needsPlan || row.planned) && S.time(row.planned) === null) throw Error('Informe uma data programada válida.');
        if (row.actual && (S.time(row.actual) === null || row.actual > current)) throw Error('A data realizada deve ser válida e não pode estar no futuro.');
        if (row.started && (S.time(row.started) === null || row.started > current)) throw Error('A data de início deve ser válida e não pode estar no futuro.');
        if (row.started && row.plantingId && row.started < field.plantingDate) throw Error('O início não pode ser anterior ao plantio.');
        if (row.started && row.actual && row.actual < row.started) throw Error('A conclusão não pode ser anterior ao início.');
        if (!Number.isFinite(Number(row.area)) || Number(row.area) <= 0 || Number(row.area) > field.area) throw Error('A área deve ser maior que zero e não pode ultrapassar o talhão.');
        if (row.dose !== null && row.dose !== '' && row.dose !== undefined && (!Number.isFinite(Number(row.dose)) || Number(row.dose) < 0 || Number(row.dose)>1000000)) throw Error('Informe uma dose válida entre zero e 1.000.000.');
        if(row.doseUnit===''||String(row.doseUnit||'L/ha').length>30)throw Error('Informe uma unidade de dose com até 30 caracteres.');
        if (String(row.product || '').length > 150 || String(row.responsible || '').length > 150 || String(row.notes || '').length > 2000) throw Error('Confira o tamanho dos textos informados.');
        return true;
    }
    const api = Object.freeze({ fieldKey, extraKey, isExtraKey, isPlannableKey, rowKey, status, tableStatus, quickUpdate, isCompleted, build, filter, sort, summarize, areaSummary, dashboardSummary, mapStatus, validate, applicationKey, matchesApplication, applicationOptions, matrix,independentSteps,isIndependent,independentKey });
    root.SprayOperations = api;
    if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
