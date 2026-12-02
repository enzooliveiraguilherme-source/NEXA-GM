/**
 * Geoportal Profissional - Grupo Michels
 * Módulo: Acompanhamento da Aplicação de Calcário (Adubação)
 */

// ==========================================================================
// ESTADO GLOBAL DA APLICAÇÃO
// ==========================================================================
const state = {
    map: null,
    fieldData: null,
    get geojsonData() { return contextualFieldData(this.fieldData, this); },
    set geojsonData(data) { this.fieldData = data; },
    harvestData: null,
    harvestSummary: null,
    harvestRenderer: null,
    harvestDataset: null,
    harvestSelected: null,
    harvestDetailLayer: null,
    geojsonLayer: null,
    basemapLayers: {},
    
    // Navegação
    currentTab: 'adubacao',
    currentSubTab: 'calcario',
    
    // Filtros
    currentFazenda: 'FE',
    currentGleba: 'ALL',
    currentAno: '2026',
    currentCultura: 'Soja',
    currentProduto: 'Calcário PRNT 80',
    lastAdubacaoProduto: 'Calcário PRNT 80',
    sharedSeedVarieties: [],
    
    // Perfil / Permissão ('editor' | 'viewer')
    userRole: 'viewer',
    currentUser: 'Enzo Oliveira',
    
    // Configurações Dinâmicas (Persistidas)
    anos: ['2026', '2027'],
    culturas: ['Soja', 'Milho'],
    produtos: [
        'Calcário PRNT 80',
        'Calcário 2026',
        'Calcário Dolomítico 75',
        'Produto ABC 90'
    ],
    
    // Talhão atualmente selecionado para edição
    selectedFeature: null,
    selectedTalhaoRecord: null,
    selectedFeatures: new Map(),
    shiftPressed: false,

    // Modo Operacional ('aplicacao' | 'planejamento')
    operationalMode: 'aplicacao'
};

// Os limites de uma safra/operação não substituem o cadastro das demais.
function contextualFieldData(data, context) {
    if (!data) return data;
    const matches = scope => scope.operationType === context.currentTab && String(scope.ano) === String(context.currentAno) && (!scope.cultureScope || String(scope.cultureScope).trim().toUpperCase() === String(context.currentCultura).trim().toUpperCase());
    return { ...data, features: data.features.flatMap(feature => {
        const properties = feature.properties || {};
        if (properties.MapOnlyContexts && !properties.MapOnlyContexts.some(matches)) return [];
        const override = properties.MapContexts?.find(scope => scope.cultureScope && matches(scope)) || properties.MapContexts?.find(matches);
        if (override?.hidden) return [];
        if (!override?.geometry) return [feature];
        return [{ ...feature, geometry: override.geometry, properties: { ...properties, Area: override.area } }];
    }) };
}

// Cores Oficiais de Status (RGB Especificado)
const STATUS_COLORS = {
    concluido: {
        fillColor: 'rgb(6, 178, 0)',       // #06B200
        label: 'Concluído'
    },
    em_andamento: {
        fillColor: 'rgb(255, 165, 0)',   // #FFA500
        label: 'Em Andamento'
    },
    nao_iniciado: {
        fillColor: 'rgb(227, 26, 28)',   // #E31A1C
        label: 'Não Iniciado'
    }
};

// ==========================================================================
// INICIALIZAÇÃO DO SISTEMA
// ==========================================================================
document.addEventListener('DOMContentLoaded', async () => {
    const authenticated = await (window.portalReady || Promise.resolve(false));
    if (!authenticated) return;
    const accessRole = window.portalAccessRole;
    state.userRole = accessRole === 'visualizador' ? 'viewer' : 'editor';
    state.currentUser = window.portalProfile?.full_name || window.portalUser?.email || 'Usuário';
    state.currentFazenda = 'ALL';
    state.currentGleba = window.portalFarm.gleba || 'ALL';
    state.cloudStore = window.GeoCloudStore.create(window.supabaseClient, window.portalFarms.map(farm => farm.code));
    loadListsFromStorage();
    initMap();
    setupEventListeners();
    OperationExport.init(state,PlanningManager);
    AdubacaoModal.init();
    updateRoleUI();
    await window.SeedCycleCatalog?.load();
    SharedSeedCatalog.load();
    loadData();
});

// Inicialização do Mapa Leaflet
function initMap() {
    state.map = L.map('map', {
        zoomControl: false,
        attributionControl: false,
        boxZoom: false
    }).setView([-10.35, -52.25], 11);
    
    L.control.zoom({ position: 'topright' }).addTo(state.map);

    // Definição dos mapas base
    state.basemapLayers = {
        esri: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
            attribution: 'Tiles &copy; Esri',
            maxZoom: 19
        }),
        blank: L.layerGroup()
    };

    // Sobreposição de 1 px evita frestas entre imagens em escalas fracionárias
    // do navegador, sem alterar a posição dos blocos ou as geometrias GIS.
    state.basemapLayers.esri.on('tileloadstart', function ({ tile }) {
        const size = this.getTileSize();
        tile.style.width = `${size.x + 1}px`;
        tile.style.height = `${size.y + 1}px`;
    });
    state.basemapLayers.esri.addTo(state.map);
}

// ==========================================================================
// PERSISTÊNCIA & MODELO DE DADOS (LOCALSTORAGE)
// ==========================================================================
const STORAGE_KEYS = {
    RECORDS: 'geoportal_calcario_records_v1',
    PRODUTOS: 'geoportal_calcario_produtos_v1',
    ANOS: 'geoportal_calcario_anos_v1',
    CULTURAS: 'geoportal_calcario_culturas_v1',
    ROLE: 'geoportal_calcario_role_v1',
    PLANNING: 'geoportal_calcario_planning_v1'
};

const SharedSeedCatalog = {
    tableName: 'seed_varieties',

    normalize(name) {
        return String(name || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');
    },

    collectLocalNames() {
        const names = new Set();
        Object.values(getAllRecords()).forEach(record => {
            const name = record && record.variedadeSemente ? String(record.variedadeSemente).trim() : '';
            if (name) names.add(name);
        });
        return Array.from(names);
    },

    mergeNames(names) {
        const merged = new Map();
        [...state.sharedSeedVarieties, ...names].forEach(name => {
            const cleanName = String(name || '').trim().replace(/\s+/g, ' ');
            const normalized = this.normalize(cleanName);
            if (normalized && !window.SeedCycleCatalog?.isExcluded(cleanName, state.currentCultura) && !merged.has(normalized)) merged.set(normalized, cleanName);
        });
        state.sharedSeedVarieties = Array.from(merged.values()).sort((a, b) => a.localeCompare(b, 'pt-BR'));
    },

    async load() {
        const client = window.supabaseClient;
        if (!client) return;

        try {
            const { data, error } = await client
                .from(this.tableName)
                .select('name')
                .order('name', { ascending: true });

            if (error) throw error;
            this.mergeNames((data || []).map(item => item.name));
            this.mergeNames(window.SeedCycleCatalog?.names || []);

            if (state.userRole === 'editor') {
                await this.syncLocalNames();
            }

            if (typeof AdubacaoModal !== 'undefined' && AdubacaoModal.currentFeature) {
                AdubacaoModal.populateVariedadeSuggestions();
            }
        } catch (error) {
            console.warn('Catálogo compartilhado de sementes indisponível; usando lista local.', error);
            this.mergeNames(this.collectLocalNames());
        }
    },

    async syncLocalNames() {
        const names = this.collectLocalNames().filter(name => !window.SeedCycleCatalog?.isExcluded(name, state.currentCultura));
        if (!names.length) return;

        const userId = window.portalUser?.id;
        if (!userId) return;

        const rows = names.map(name => ({
            name: String(name).trim().replace(/\s+/g, ' '),
            normalized_name: this.normalize(name),
            created_by: userId,
            created_by_name: state.currentUser
        }));

        const { error } = await window.supabaseClient
            .from(this.tableName)
            .upsert(rows, { onConflict: 'normalized_name', ignoreDuplicates: true });

        if (error) throw error;
        this.mergeNames(names);
    },

    async add(name) {
        const cleanName = String(name || '').trim().replace(/\s+/g, ' ');
        if (!cleanName || window.SeedCycleCatalog?.isExcluded(cleanName, state.currentCultura)) return;
        this.mergeNames([cleanName]);

        const client = window.supabaseClient;
        const userId = window.portalUser?.id;
        if (!client || !userId || state.userRole === 'viewer') return;

        try {
            const { error } = await client
                .from(this.tableName)
                .upsert({
                    name: cleanName,
                    normalized_name: this.normalize(cleanName),
                    created_by: userId,
                    created_by_name: state.currentUser
                }, { onConflict: 'normalized_name', ignoreDuplicates: true });
            if (error) throw error;
        } catch (error) {
            console.warn('Não foi possível compartilhar a variedade de semente.', error);
        }
    }
};

function isPlantioMode() {
    return state.currentTab === 'plantio';
}

window.addEventListener?.('geoportal:seed-cycles-changed', () => {
    SharedSeedCatalog.mergeNames(window.SeedCycleCatalog?.names || []);
    if (AdubacaoModal.currentFeature) AdubacaoModal.populateVariedadeSuggestions();
    if (isPlantingAnalysisMode() && state.geojsonData) renderMap(false);
});

function isOperationalMapMode() {
    return (state.currentTab === 'adubacao' && state.currentSubTab !== 'logistica') || (state.currentTab === 'plantio' && !isPlantingAnalysisMode());
}

function isPlantingAnalysisMode() {
    return state.currentTab === 'plantio' && ['planejamento-plantio', 'data-estimada-colheita', 'variedades-plantadas'].includes(state.currentSubTab);
}

const TalhaoSelection = {
    key(feature) {
        const p = feature.properties;
        return getRecordKey(p.Fazenda, p.Campo, state.currentAno, state.currentCultura, state.currentProduto);
    },
    toggle(feature) {
        if (state.userRole === 'viewer' || !isOperationalMapMode() || state.operationalMode !== 'aplicacao') return;
        const key = this.key(feature);
        if (state.selectedFeatures.has(key)) state.selectedFeatures.delete(key);
        else state.selectedFeatures.set(key, feature);
        updateMapStylesAndKPIs();
    },
    clear() {
        state.selectedFeatures.clear();
        updateMapStylesAndKPIs();
    },
    updateUI() {
        const visible = isOperationalMapMode() && state.operationalMode === 'aplicacao' && state.userRole !== 'viewer';
        if (!visible || Array.from(state.selectedFeatures).some(([key, feature]) => key !== this.key(feature))) {
            state.selectedFeatures.clear();
        }
        const count = state.selectedFeatures.size;
        document.getElementById('operation-selection-bar')?.classList.toggle('hidden', !visible || count === 0);
        const summary = document.getElementById('operation-selection-summary');
        if (summary) summary.textContent = count ? `${count} ${count === 1 ? 'talhão selecionado' : 'talhões selecionados'}. Clique com o botão direito em um deles para editar.` : 'Segure Shift e clique nos talhões; depois use o botão direito para editar a seleção.';
        const edit = document.getElementById('btn-edit-selected-talhoes');
        if (edit) edit.disabled = count === 0;
        const clear = document.getElementById('btn-clear-selected-talhoes');
        if (clear) clear.disabled = count === 0;
    }
};

function plantingProgressIncludes(feature) {
    return state.currentTab !== 'plantio' || state.currentSubTab !== 'mapa-plantio' || window.PlantingEligibility.enabled(feature);
}

function featureMatchesFilters(feature) {
    const properties = feature && feature.properties ? feature.properties : {};
    const matchesFazenda = state.currentFazenda === 'ALL' || properties.Fazenda === state.currentFazenda;
    const matchesGleba = state.currentGleba === 'ALL' || properties.Gleba === state.currentGleba;
    return matchesFazenda && matchesGleba;
}

function getCurrentOperationLabel() {
    return isPlantioMode() ? 'Plantio' : 'Aplicação de Calcário';
}

// ==========================================================================
// GERENCIADOR DE PLANEJAMENTO DE TALHÕES POR PRODUTO
// ==========================================================================
const PlanningManager = {
    getAllPlanning() {
        return state.cloudStore?.getPlanning() || {};
    },

    getKey(fazenda, ano, cultura, produto, gleba = state.currentGleba) {
        const f = (fazenda || state.currentFazenda || 'ALL').trim().toUpperCase();
        const g = (gleba || 'ALL').trim().toUpperCase();
        const a = (ano || state.currentAno).trim();
        const c = (cultura || state.currentCultura).trim().toUpperCase();
        const p = (produto || state.currentProduto).trim().toUpperCase();
        return `${state.currentTab.toUpperCase()}__${f}__${g}__${a}__${c}__${p}`;
    },

    getPlannedFields(fazenda, ano, cultura, produto) {
        if (fazenda === 'ALL') return [...new Set([...new Set(state.geojsonData.features.filter(featureMatchesFilters)
            .map(feature => feature.properties.Fazenda))].flatMap(code => this.getPlannedFields(code, ano, cultura, produto)))];
        const all = this.getAllPlanning();
        const key = this.getKey(fazenda, ano, cultura, produto);
        if (all && Array.isArray(all[key])) {
            return all[key];
        }
        const farmKey = this.getKey(fazenda, ano, cultura, produto, 'ALL');
        if (Array.isArray(all[farmKey])) return all[farmKey];

        // Compatibilidade com planejamentos salvos antes da inclusão de Gleba e Plantio.
        if (state.currentTab === 'adubacao' && state.currentGleba === 'ALL') {
            const legacyFazenda = (state.currentFazenda || 'ALL').trim().toUpperCase();
            const legacyAno = (ano || state.currentAno).trim();
            const legacyCultura = (cultura || state.currentCultura).trim().toUpperCase();
            const legacyProduto = (produto || state.currentProduto).trim().toUpperCase();
            const legacyKey = `${legacyFazenda}__${legacyAno}__${legacyCultura}__${legacyProduto}`;
            if (Array.isArray(all[legacyKey])) return all[legacyKey];
        }
        
        // Se ainda não tem planejamento customizado para este produto, inclui inicialmente todos os talhões da fazenda
        if (state.geojsonData) {
            const defaultList = state.geojsonData.features
                .filter(feature => featureMatchesFilters(feature) && feature.properties.Fazenda === fazenda)
                .map(f => f.properties.Campo);
            return defaultList;
        }
        return [];
    },

    async setPlannedFields(fazenda, ano, cultura, produto, fieldList) {
        if (state.userRole !== 'editor') return;
        try {
            if (!state.cloudStore) throw new Error('A conexão com o banco está indisponível.');
            const farms = fazenda === 'ALL' ? [...new Set(state.geojsonData.features.filter(featureMatchesFilters).map(feature => feature.properties.Fazenda))] : [fazenda];
            for (const code of farms) {
                const valid = new Set(state.geojsonData.features.filter(feature => featureMatchesFilters(feature) && feature.properties.Fazenda === code).map(feature => feature.properties.Campo));
                await state.cloudStore.savePlan({ operationType: state.currentTab, fazenda: code,
                    gleba: state.currentGleba, ano, cultura, produto }, fieldList.filter(campo => valid.has(campo)));
            }
            updateMapStylesAndKPIs();
            updatePlanningBannerUI();
        } catch (error) { window.alert(error.message || 'Não foi possível salvar o planejamento.'); }
    },

    isTalhaoPlanned(fazenda, campo, ano, cultura, produto) {
        if(state.currentTab==='plantio' && ano===state.currentAno && cultura===state.currentCultura){
            const feature=state.geojsonData?.features.find(f=>f.properties.Fazenda===fazenda && f.properties.Campo===campo);
            if(feature)return window.PlantingEligibility.enabled(feature);
        }
        const planned = this.getPlannedFields(fazenda, ano, cultura, produto);
        return planned.includes(campo);
    },

    toggleTalhao(fazenda, campo, ano, cultura, produto) {
        let planned = [...this.getPlannedFields(fazenda, ano, cultura, produto)];
        const idx = planned.indexOf(campo);
        if (idx >= 0) {
            planned.splice(idx, 1);
        } else {
            planned.push(campo);
        }
        return this.setPlannedFields(fazenda, ano, cultura, produto, planned);
    },

    selectAll(fazenda, ano, cultura, produto) {
        if (!state.geojsonData) return;
        const allFields = state.geojsonData.features
            .filter(featureMatchesFilters)
            .map(f => f.properties.Campo);
        return this.setPlannedFields(fazenda, ano, cultura, produto, allFields);
    },

    clearAll(fazenda, ano, cultura, produto) {
        return this.setPlannedFields(fazenda, ano, cultura, produto, []);
    }
};

window.PlantingEligibility = Object.freeze({
    enabled(feature) {
        const p=feature.properties,all=PlanningManager.getAllPlanning();
        const list=gleba=>all[PlanningManager.getKey(p.Fazenda,state.currentAno,state.currentCultura,'Plantio',gleba)];
        for(const gleba of ['PLANTIO_HABILITACAO',p.Gleba || 'ALL','ALL']){const fields=list(gleba);if(Array.isArray(fields))return fields.includes(p.Campo);}
        return true;
    },
    async toggle(feature) {
        if(state.userRole!=='editor' || !['admin','projetista'].includes(window.portalAccessRole) || !window.PlantingPlanning?.active(state))return;
        const p=feature.properties;
        const fields=[...new Set(state.geojsonData.features.filter(f=>f.properties.Fazenda===p.Fazenda && (f.properties.Campo===p.Campo ? !this.enabled(f) : this.enabled(f))).map(f=>f.properties.Campo))];
        await state.cloudStore.savePlan({operationType:'plantio',fazenda:p.Fazenda,gleba:'PLANTIO_HABILITACAO',ano:state.currentAno,cultura:state.currentCultura,produto:'Plantio'},fields);
        updateMapStylesAndKPIs();
    }
});

function loadListsFromStorage() {
    try {
        const storedProds = localStorage.getItem(STORAGE_KEYS.PRODUTOS);
        if (storedProds) state.produtos = JSON.parse(storedProds);

        const storedAnos = localStorage.getItem(STORAGE_KEYS.ANOS);
        if (storedAnos) state.anos = JSON.parse(storedAnos);

        const storedCulturas = localStorage.getItem(STORAGE_KEYS.CULTURAS);
        if (storedCulturas) state.culturas = JSON.parse(storedCulturas);

        // O perfil vem do Supabase. O navegador não é fonte de permissão.
    } catch (e) {
        console.warn('Aviso ao carregar dados do LocalStorage:', e);
    }
}

function saveListsToStorage() {
    try {
        localStorage.setItem(STORAGE_KEYS.PRODUTOS, JSON.stringify(state.produtos));
        localStorage.setItem(STORAGE_KEYS.ANOS, JSON.stringify(state.anos));
        localStorage.setItem(STORAGE_KEYS.CULTURAS, JSON.stringify(state.culturas));
        localStorage.setItem(STORAGE_KEYS.ROLE, state.userRole);
    } catch (e) {
        console.error('Erro ao salvar no LocalStorage:', e);
    }
}

// Chave única para persistência por talhão + safra + cultura + produto
function getRecordKey(fazenda, campo, ano, cultura, produto) {
    const f = (fazenda || 'SEM_FAZENDA').trim().toUpperCase();
    const c = (campo || 'SEM_CAMPO').trim().toUpperCase();
    const a = (ano || state.currentAno).trim();
    const cu = (cultura || state.currentCultura).trim().toUpperCase();
    const p = (produto || state.currentProduto).trim().toUpperCase();
    return `${f}__${c}__${a}__${cu}__${p}`;
}

function getAllRecords() {
    return state.cloudStore?.getRecords() || {};
}

function getTalhaoRecord(fazenda, campo, ano, cultura, produto, areaTotal = 0) {
    const records = getAllRecords();
    const key = getRecordKey(fazenda, campo, ano, cultura, produto);
    
    if (records[key]) {
        return records[key];
    }
    
    return {
        fazenda: fazenda,
        campo: campo,
        ano: ano,
        cultura: cultura,
        produto: produto,
        status: 'nao_iniciado',
        areaTotal: parseFloat(areaTotal) || 0,
        areaRealizada: 0,
        percentualRealizado: 0,
        taxaAplicada: null,
        variedadeSemente: '',
        dataPlantio: '',
        tipoProgresso: 'percentual',
        usuario: 'Sistema',
        ultimaAlteracao: new Date().toISOString(),
        historico: []
    };
}

// ==========================================================================
// CONTROLE DE PERMISSÕES (EDITOR VS VISUALIZADOR)
// ==========================================================================
function canAccessSprayDesignerMap() {
    return ['projetista', 'admin'].includes(window.portalAccessRole);
}

function updateSprayMapAccess() {
    const allowed = canAccessSprayDesignerMap();
    document.querySelectorAll('[data-spray-view="mapa-pulverizacao"], [data-spray-view="tabela-pulverizacao"]').forEach(button => {
        button.hidden = !allowed;
        button.classList.toggle('hidden', !allowed);
    });
    if (!allowed && state.currentTab === 'pulverizacao' && ['mapa-pulverizacao', 'tabela-pulverizacao'].includes(state.currentSubTab)) {
        state.currentSubTab = 'resumo-aplicacao';
    }
}

function updateRoleUI() {
    updateSprayMapAccess();
    const isViewer = (state.userRole === 'viewer');
    window.OperationExport?.updateAccess?.(state);
    if (state.currentTab === 'pulverizacao' && state.geojsonData) window.SprayControl?.refresh(state, state.geojsonData.features.filter(featureMatchesFilters));
    if (isPlantingAnalysisMode() && state.geojsonData) {
        window.PlantingMaps?.refresh(state, state.geojsonData.features.filter(featureMatchesFilters));
        window.PlantingMaps?.refreshLabels(state);
    }
    
    const btnEditor = document.getElementById('role-editor-btn');
    const btnViewer = document.getElementById('role-viewer-btn');
    if (btnEditor) btnEditor.classList.toggle('active', !isViewer);
    if (btnViewer) btnViewer.classList.toggle('active', isViewer);

    const btnAddAno = document.getElementById('btn-add-ano');
    const btnAddCultura = document.getElementById('btn-add-cultura');
    const btnAddProduto = document.getElementById('btn-add-produto');
    
    if (btnAddAno) btnAddAno.classList.toggle('hidden', isViewer);
    if (btnAddCultura) btnAddCultura.classList.toggle('hidden', isViewer);
    if (btnAddProduto) btnAddProduto.classList.toggle('hidden', isViewer);

    const modalBackdrop = document.getElementById('adubacao-modal-backdrop');
    if (isViewer) TalhaoSelection.clear();
    else TalhaoSelection.updateUI();
    if (modalBackdrop && !modalBackdrop.classList.contains('hidden') && state.selectedFeature) {
        AdubacaoModal.open(isViewer ? state.selectedFeature : AdubacaoModal.currentFeatures);
    }
}

// ==========================================================================
// CARREGAMENTO DOS DADOS GEOJSON
// ==========================================================================
async function loadData() {
    try {
        state.geojsonData = await state.cloudStore.load();
        if (!state.geojsonData.features.length) throw new Error('Os talhões desta fazenda ainda precisam ser cadastrados pelo administrador.');
        Object.values(getAllRecords()).forEach(record => {
            if (!state.anos.includes(record.ano)) state.anos.push(record.ano);
            if (!state.culturas.includes(record.cultura)) state.culturas.push(record.cultura);
            if (record.operationType === 'adubacao' && !state.produtos.includes(record.produto)) state.produtos.push(record.produto);
        });
        
        populateFazendaFilter(state.geojsonData);
        populateGlebaFilter(state.geojsonData);
        populateDropdowns();
        updateOperationUI();
        renderMap(true);
        window.GeoLegacyImport.mount(state, () => updateMapStylesAndKPIs());
        
        const overlay = document.getElementById('loading-overlay');
        if (overlay) overlay.classList.add('hidden');
        loadHarvestTest();
        
    } catch (error) {
        console.error('Erro ao carregar dados espaciais:', error);
        const overlayText = document.querySelector('.loading-overlay p');
        if (overlayText) overlayText.textContent = error.message || 'Não foi possível carregar os dados do banco. Atualize a página para tentar novamente.';
        const spinner = document.querySelector('.spinner');
        if (spinner) spinner.style.display = 'none';
    }
}

function getActiveMapData() {
    return state.currentTab === 'colheita'
        ? (state.harvestData || { type: 'FeatureCollection', features: [] })
        : state.geojsonData;
}

async function loadHarvestTest() {
    const status = document.getElementById('harvest-import-status');
    try {
        state.harvestDataset = await HarvestStore.load();
        state.harvestSummary = state.harvestDataset.index;
        const fields=new Set(state.harvestSummary.records.map(record=>HarvestStore.fieldKey(record.fazenda,record.campo)));
        const cadastralFeatures=[...(state.cloudStore?.getArchivedFields?.() || []),...state.geojsonData.features];
        const features=new Map(cadastralFeatures.filter(feature=>fields.has(HarvestStore.fieldKey(feature.properties.Fazenda,feature.properties.Campo)))
            .map(feature=>[HarvestStore.fieldKey(feature.properties.Fazenda,feature.properties.Campo),feature]));
        for(const dataset of state.harvestDataset.datasets)for(const feature of dataset.index.features||[]) {
            const key=HarvestStore.fieldKey(feature.properties.Fazenda,feature.properties.Campo);
            const gleba=features.get(key)?.properties.Gleba || window.portalFarms?.find(farm=>farm.code===feature.properties.Fazenda)?.gleba;
            features.set(key,{...feature,properties:{...feature.properties,Gleba:gleba || feature.properties.Gleba}});
        }
        state.harvestData = { type: 'FeatureCollection', features: [...features.values()].map(feature => {
            const record = state.harvestSummary.records.find(r => r.fazenda===feature.properties.Fazenda && r.campo === feature.properties.Campo);
            return { ...feature, properties: { ...feature.properties, produtividade: record?.mean ?? null, unidade_produtividade: 'sc/ha' } };
        }) };
        HarvestView.init(state);
        if (state.currentTab === 'colheita') refreshMapFilters();
    } catch (error) {
        if (status) status.textContent = 'Dados não importados. Não foi possível carregar a colheita.';
        console.warn('Teste de colheita indisponível:', error);
    }
}

function refreshMapFilters() {
    const data = getActiveMapData();
    if (!data) return;
    populateGlebaFilter(data);
    populateFazendaFilter(data);
    const select = document.getElementById('fazenda-filter');
    if (select) select.value = state.currentFazenda;
    if (state.currentTab === 'colheita') HarvestView.refreshFilters(state);
}

// ==========================================================================
// POPULAÇÃO DE FILTROS & DROPDOWNS
// ==========================================================================
function populateFazendaFilter(data) {
    const fazendas = new Set();
    data.features.forEach(feature => {
        if (feature.properties && feature.properties.Fazenda && (state.currentGleba === 'ALL' || feature.properties.Gleba === state.currentGleba)) {
            fazendas.add(feature.properties.Fazenda);
        }
    });
    
    const select = document.getElementById('fazenda-filter');
    if (!select) return;
    
    select.innerHTML = '';
    select.appendChild(new Option('Todas as fazendas', 'ALL'));
    
    const sorted = Array.from(fazendas).sort();
    sorted.forEach(fazenda => {
        const option = document.createElement('option');
        option.value = fazenda;
        option.textContent = fazenda === 'FE2' ? 'Esperança 2 (FE2)' : `Fazenda ${fazenda}`;
        select.appendChild(option);
    });
    
    if (!fazendas.has(state.currentFazenda)) state.currentFazenda = 'ALL';
    select.value = state.currentFazenda;
}

function populateGlebaFilter(data) {
    const glebas = new Set();
    data.features.forEach(feature => {
        const properties = feature.properties || {};
        if (properties.Gleba) glebas.add(properties.Gleba);
    });

    const select = document.getElementById('gleba-filter');
    if (!select) return;

    const previousValue = state.currentGleba;
    select.innerHTML = '<option value="ALL">Todas as Glebas</option>';
    Array.from(glebas).sort((a, b) => a.localeCompare(b, 'pt-BR')).forEach(gleba => {
        const option = document.createElement('option');
        option.value = gleba;
        option.textContent = `Gleba ${gleba}`;
        select.appendChild(option);
    });

    state.currentGleba = glebas.has(previousValue) ? previousValue : 'ALL';
    select.value = state.currentGleba;
}

function seasonFilterLabel(year) {
    return ({ '2026': '25/26', '2027': '26/27' })[String(year)] || String(year ?? '');
}

function populateDropdowns() {
    // Anos
    const selectAno = document.getElementById('filter-ano');
    if (selectAno) {
        selectAno.innerHTML = '';
        state.anos.forEach(ano => {
            const opt = document.createElement('option');
            opt.value = ano;
            opt.textContent = seasonFilterLabel(ano);
            selectAno.appendChild(opt);
        });
        selectAno.value = state.currentAno;
    }

    // Culturas
    const selectCultura = document.getElementById('filter-cultura');
    if (selectCultura) {
        selectCultura.innerHTML = '';
        state.culturas.forEach(cultura => {
            const opt = document.createElement('option');
            opt.value = cultura;
            opt.textContent = cultura;
            selectCultura.appendChild(opt);
        });
        selectCultura.value = state.currentCultura;
    }

    // Produtos
    const selectProduto = document.getElementById('filter-produto');
    if (selectProduto) {
        selectProduto.innerHTML = '';
        state.produtos.forEach(prod => {
            const opt = document.createElement('option');
            opt.value = prod;
            opt.textContent = prod;
            selectProduto.appendChild(opt);
        });
        selectProduto.value = state.currentProduto;
    }

    updateFilterTag();
}

function updateFilterTag() {
    const fazendaLabel = state.currentFazenda === 'ALL' ? 'Todas' : state.currentFazenda;
    const glebaLabel = state.currentGleba === 'ALL' ? 'Todas as Glebas' : `Gleba ${state.currentGleba}`;
    const tagFaz = document.getElementById('tag-fazenda');
    const tagGleba = document.getElementById('tag-gleba');
    const tagAno = document.getElementById('tag-ano');
    const tagCul = document.getElementById('tag-cultura');
    const tagPro = document.getElementById('tag-produto');
    const dashFaz = document.getElementById('dash-fazenda-name');

    if (tagFaz) tagFaz.textContent = fazendaLabel;
    if (tagGleba) tagGleba.textContent = glebaLabel;
    if (tagAno) tagAno.textContent = seasonFilterLabel(state.currentAno);
    if (tagCul) tagCul.textContent = state.currentCultura;
    if (tagPro) tagPro.textContent = state.currentTab === 'pulverizacao' ? 'Pulverização' : state.currentProduto;
    if (dashFaz) dashFaz.textContent = `${state.currentFazenda === 'ALL' ? 'Fazendas: Todas' : `Fazenda: ${fazendaLabel}`} • ${glebaLabel}`;
}

// ==========================================================================
// CONFIGURAÇÃO VISUAL DAS OPERAÇÕES
// ==========================================================================
const OPERACOES_CONFIG = {
    colheita: {
        name: 'Colheita',
        icon: 'fa-solid fa-wheat-awn',
        color: '#f59e0b',
        fillColor: '#d97706',
        borderColor: '#b45309'
    },
    aerea: {
        name: 'Pulverização Aérea',
        icon: 'fa-solid fa-plane',
        color: '#3b82f6',
        fillColor: '#2563eb',
        borderColor: '#1d4ed8'
    },
    adubacao: {
        name: 'Adubação',
        icon: 'fa-solid fa-seedling',
        color: '#10b981',
        fillColor: '#059669',
        borderColor: '#047857'
    },
    plantio: {
        name: 'Plantio',
        icon: 'fa-solid fa-leaf',
        color: '#16a34a',
        fillColor: '#15803d',
        borderColor: '#166534'
    },
    pulverizacao: {
        name: 'Pulverização',
        icon: 'fa-solid fa-spray-can',
        color: '#8b5cf6',
        fillColor: '#7c3aed',
        borderColor: '#6d28d9'
    }
};

// ==========================================================================
// RENDERIZAÇÃO DO MAPA & POLÍGONOS (BORDA PRETA FINA NORMAL)
// ==========================================================================
function isCalcarioMode() {
    return isOperationalMapMode();
}

function updateOperationUI() {
    updateSprayMapAccess();
    const logistics = !!window.FertilizerLogistics?.active(state);
    document.body.classList.toggle('fertilizer-logistics', logistics);
    const plantio = isPlantioMode();
    const analysis = isPlantingAnalysisMode();
    const harvest = state.currentTab === 'colheita';
    const plantingTab = state.currentTab === 'plantio';
    document.getElementById('calcario-mode-container')?.classList.toggle('hidden', plantingTab);
    if (plantingTab) state.operationalMode = 'aplicacao';
    document.getElementById('btn-mode-aplicacao')?.classList.toggle('active',state.operationalMode==='aplicacao');
    document.getElementById('btn-mode-planejamento')?.classList.toggle('active',state.operationalMode==='planejamento');
    document.body.classList.toggle('planting-view', plantingTab);
    const labelControls = document.getElementById('planting-label-controls');
    if (labelControls) {
        labelControls.hidden = !plantingTab;
        labelControls.classList.toggle('hidden', !plantingTab);
        if (!plantingTab) labelControls.open = false;
    }
    const operational = isOperationalMapMode();
    const spraying = state.currentTab === 'pulverizacao';
    const spraySummary = spraying && state.currentSubTab === 'resumo-aplicacao';
    const sprayMap = spraying && ['mapa-pulverizacao','resumo-aplicacao'].includes(state.currentSubTab);
    document.body.classList.toggle('spraying', spraying);
    document.body.classList.toggle('spray-map-view', sprayMap);
    document.body.classList.toggle('spray-table-view', spraying && !sprayMap);
    document.getElementById('map-container')?.classList.toggle('hidden', spraying && !sprayMap);
    document.getElementById('spray-map-filter-group')?.classList.toggle('hidden', !sprayMap || spraySummary);
    document.getElementById('spray-map-dashboard')?.classList.toggle('hidden', !sprayMap || spraySummary);
    document.getElementById('spray-summary-filter-group')?.classList.toggle('hidden', !spraySummary);
    document.getElementById('spray-summary-dashboard')?.classList.toggle('hidden', !spraySummary);
    document.querySelectorAll('[data-spray-view]').forEach(button=>{
        const selected = spraying && button.dataset.sprayView === state.currentSubTab;
        button.classList.toggle('active', selected);
        button.setAttribute('aria-pressed', String(selected));
    });
    const sprayPanel = document.getElementById('spray-panel');
    if (sprayPanel) sprayPanel.hidden = !spraying || sprayMap;
    const operation = OPERACOES_CONFIG[state.currentTab];
    const heading = document.querySelector('.portal-heading h1');
    if (heading && operation) heading.textContent = logistics ? 'Adubação · Logística' : operation.name;
    document.getElementById('calcario-dashboard')?.classList.toggle('hidden', !operational);
    document.getElementById('calcario-filter-bar')?.classList.toggle('hidden', !operational && !analysis && !spraying);
    document.getElementById('generic-op-bar')?.classList.toggle('hidden', logistics || operational || analysis || spraying || state.currentTab === 'aerea');
    document.body.classList.toggle('planting-analysis', analysis);
    if (operation) {
        const name = document.getElementById('generic-op-name');
        if (name) name.textContent = operation.name;
    }
    document.getElementById('harvest-import-section')?.classList.toggle('hidden', !harvest);
    document.getElementById('farm-filter-section')?.classList.toggle('hidden', harvest || (window.portalFarms || []).length < 2);
    document.querySelectorAll('.harvest-detail').forEach(element => element.classList.toggle('hidden', !harvest));
    const setText = (id, value) => {
        const element = document.getElementById(id);
        if (element) element.textContent = value;
    };

    const productGroup = document.getElementById('operation-product-filter-group');
    if (productGroup) productGroup.classList.toggle('hidden', plantio || spraying);
    document.querySelectorAll('.plantio-only').forEach(element => {
        element.classList.toggle('hidden', !plantio);
    });

    setText('dashboard-operation-title', plantio ? 'Acompanhamento do Plantio' : 'Acompanhamento da Aplicação de Calcário');
    setText('kpi-realizada-subtitle', plantio ? 'Plantado até o momento' : 'Aplicado até o momento');
    setText('operation-status-title', plantio ? 'SELECIONE O STATUS DO PLANTIO:' : 'SELECIONE O STATUS DA APLICAÇÃO:');
    setText('status-concluido-sub', plantio ? '100% da área plantada' : '100% da área aplicada');
    setText('status-andamento-sub', plantio ? 'Plantio parcial' : 'Aplicação parcial');
    setText('status-nao-iniciado-sub', plantio ? 'Nenhum plantio' : 'Nenhuma aplicação');
    setText('cadastral-produto-label', plantio ? 'OPERAÇÃO' : 'PRODUTO');
    setText('tag-produto', plantio ? 'Plantio' : state.currentProduto);

    const executionButtonLabel = document.querySelector('#btn-mode-aplicacao span');
    if (executionButtonLabel) executionButtonLabel.textContent = plantio ? 'Execução' : 'Aplicação';
    const planningHint = document.querySelector('.planning-hint');
    if (planningHint) {
        planningHint.textContent = plantio
            ? 'Clique nos talhões para ativar/desativar do planejamento de '
            : 'Clique nos talhões para ativar/desativar do produto: ';
        const strong = document.createElement('strong');
        strong.id = 'plan-prod-title';
        strong.textContent = plantio ? 'Plantio' : state.currentProduto;
        planningHint.appendChild(strong);
    }
}

function getFeatureStyle(feature) {
    if (state.currentTab === 'pulverizacao' && window.SprayControl) return window.SprayControl.style(feature);
    if (window.PlantingPlanning?.active(state)) return window.PlantingPlanning.style(state, feature);
    if (isPlantingAnalysisMode()) return window.PlantingMaps.style(state, feature);
    if (state.currentTab === 'colheita') {
        const selected = state.harvestSelected === HarvestView.fieldKey(feature);
        return { color:'#000000', fillColor:'transparent', fillOpacity:0, weight:selected ? 1.3 : 0.8 };
    }
    if (!isCalcarioMode()) {
        return {
            fillColor: 'transparent',
            weight: 0.8,
            opacity: 1,
            color: '#000000',
            fillOpacity: 0
        };
    }

    const p = feature.properties || {};
    if (state.operationalMode === 'aplicacao' && state.selectedFeatures.has(TalhaoSelection.key(feature))) {
        return { fillColor: '#0284c7', fillOpacity: 0.75, weight: 3, opacity: 1, color: '#facc15', dashArray: null };
    }
    const isPlanned = PlanningManager.isTalhaoPlanned(p.Fazenda, p.Campo, state.currentAno, state.currentCultura, state.currentProduto);

    if (state.operationalMode === 'planejamento') {
        if (isPlanned) {
            return {
                fillColor: '#0284c7',
                fillOpacity: 0.70,
                weight: 2.5,
                opacity: 1,
                color: '#0369a1'
            };
        } else {
            return {
                fillColor: '#94a3b8',
                fillOpacity: 0.12,
                weight: 1,
                opacity: 0.6,
                color: '#64748b',
                dashArray: '4, 4'
            };
        }
    }

    // Modo Aplicação (Execução)
    if (!isPlanned) {
        return {
            fillColor: '#94a3b8',
            fillOpacity: 0.10,
            weight: 0.8,
            opacity: 0.4,
            color: '#94a3b8',
            dashArray: '3, 3'
        };
    }

    const record = getTalhaoRecord(p.Fazenda, p.Campo, state.currentAno, state.currentCultura, state.currentProduto, p.Area);
    const statusCfg = STATUS_COLORS[record.status] || STATUS_COLORS.nao_iniciado;

    return {
        fillColor: statusCfg.fillColor,
        fillOpacity: 0.75,
        weight: 0.8,
        opacity: 1,
        color: '#000000'
    };
}

function getTalhaoTooltipHtml(feature) {
    if (window.PlantingPlanning?.active(state)) return window.PlantingPlanning.tooltip(state, feature);
    if (isPlantingAnalysisMode()) return window.PlantingMaps.tooltip(state, feature);
    const p = feature.properties || {};
    const area = p.Area ? parseFloat(p.Area).toFixed(2) : '0.00';
    const campo = p.Campo || 'Sem nome';
    const fazenda = p.Fazenda || 'N/A';
    const isPlanned = PlanningManager.isTalhaoPlanned(fazenda, campo, state.currentAno, state.currentCultura, state.currentProduto);

    if (state.operationalMode === 'planejamento') {
        return `
            <div class="talhao-tooltip-inner">
                <div class="talhao-tooltip-title">${campo} (${fazenda})</div>
                <div>Área: <strong>${area} ha</strong></div>
                <div>${isPlantioMode() ? 'Operação' : 'Produto'}: <strong>${isPlantioMode() ? 'Plantio' : state.currentProduto}</strong></div>
                <span class="talhao-tooltip-badge ${isPlanned ? 'badge-concluido' : 'badge-nao-iniciado'}">
                    ${isPlanned ? '✓ Planejado' : '✗ Não Planejado'}
                </span>
            </div>
        `;
    }

    if (!isPlanned) {
        return `
            <div class="talhao-tooltip-inner">
                <div class="talhao-tooltip-title">${campo} (${fazenda})</div>
                <div>Área: <strong>${area} ha</strong></div>
                <span class="talhao-tooltip-badge" style="background:#64748b;color:#fff;">Não Planejado para ${isPlantioMode() ? 'Plantio' : state.currentProduto}</span>
            </div>
        `;
    }

    const record = getTalhaoRecord(fazenda, campo, state.currentAno, state.currentCultura, state.currentProduto, area);
    const statusCfg = STATUS_COLORS[record.status] || STATUS_COLORS.nao_iniciado;
    
    let extraInfo = '';
    if (isPlantioMode()) {
        const variedade = record.variedadeSemente || p.Variedade;
        if (variedade) extraInfo += `<div>Variedade: <strong>${escapeHtml(variedade)}</strong></div>`;
        if (record.dataPlantio) extraInfo += `<div>Data do Plantio: <strong>${formatDateBR(record.dataPlantio)}</strong></div>`;
        if (record.status === 'em_andamento') {
            extraInfo += `<div>Progresso: <strong>${record.percentualRealizado}% (${record.areaRealizada.toFixed(2)} ha)</strong></div>`;
        }
    } else if (record.status === 'concluido' && record.taxaAplicada) {
        extraInfo = `<div>Taxa: <strong>${record.taxaAplicada} t/ha</strong></div>`;
    } else if (record.status === 'em_andamento') {
        extraInfo = `<div>Progresso: <strong>${record.percentualRealizado}% (${record.areaRealizada.toFixed(2)} ha)</strong></div>`;
    }

    return `
        <div class="talhao-tooltip-inner">
            <div class="talhao-tooltip-title">${campo} (${fazenda})</div>
            <div>Área Total: <strong>${area} ha</strong></div>
            ${extraInfo}
            <span class="talhao-tooltip-badge badge-${record.status.replace('_', '-')}">${statusCfg.label}</span>
        </div>
    `;
}

function bindTalhaoTooltip(layer, feature) {
    if (isPlantingAnalysisMode()) {
        layer.unbindTooltip();
        return;
    }
    if (isCalcarioMode()) {
        const content = getTalhaoTooltipHtml(feature);
        const existingTooltip = layer.getTooltip();
        if (existingTooltip) {
            layer.setTooltipContent(content);
        } else {
            layer.bindTooltip(content, {
                className: 'talhao-tooltip',
                sticky: true,
                direction: 'top',
                interactive: false
            });
        }
    } else {
        const p = feature.properties || {};
        const campo = p.Campo || 'Sem nome';
        const fazenda = p.Fazenda || 'N/A';
        const area = HarvestImport.displayNumber(p.Area, 'ha');
        const productivity = state.currentTab === 'colheita' ? `<div>Produtividade: <strong>${escapeHtml(HarvestImport.displayNumber(p.produtividade, p.unidade_produtividade))}</strong></div>` : '';
        const content = `
            <div class="talhao-tooltip-inner">
                <div class="talhao-tooltip-title">${escapeHtml(campo)} (${escapeHtml(fazenda)})</div>
                <div>Área: <strong>${escapeHtml(area)}</strong></div>
                ${productivity}
                <div style="font-size: 0.72rem; color: #64748b; margin-top: 2px;">Clique para ver detalhes</div>
            </div>
        `;
        const existingTooltip = layer.getTooltip();
        if (existingTooltip) {
            layer.setTooltipContent(content);
        } else {
            layer.bindTooltip(content, {
                className: 'talhao-tooltip',
                sticky: true,
                direction: 'top',
                interactive: false
            });
        }
    }
}

function onEachFeature(feature, layer) {
    bindTalhaoTooltip(layer, feature);

    layer.on('popupopen', function() {
        if (isPlantingAnalysisMode() || state.currentTab === 'pulverizacao') layer.unbindTooltip();
    });
    layer.on('popupclose', function() {
        if (isPlantingAnalysisMode() || state.currentTab === 'pulverizacao') bindTalhaoTooltip(layer, feature);
    });

    layer.on('contextmenu', function(event) {
        if (state.currentTab === 'pulverizacao' && window.SpraySummary?.contextFeature(feature,event)) return;
        if (!isOperationalMapMode() || state.operationalMode !== 'aplicacao' || state.userRole === 'viewer') return;
        if (event?.originalEvent) {
            L.DomEvent.preventDefault(event.originalEvent);
            L.DomEvent.stopPropagation(event.originalEvent);
        }
        const key = TalhaoSelection.key(feature);
        if (!state.selectedFeatures.has(key)) {
            state.selectedFeatures.clear();
            state.selectedFeatures.set(key, feature);
            updateMapStylesAndKPIs();
        }
        AdubacaoModal.open(Array.from(state.selectedFeatures.values()));
    });

    layer.on('mouseover', function() {
        if (!isCalcarioMode() && !isPlantingAnalysisMode() && state.currentTab !== 'pulverizacao') {
            layer.setStyle({
                weight: 1.8,
                color: '#000000',
                fillOpacity: 0
            });
        }
    });

    layer.on('mouseout', function() {
        if (!isCalcarioMode()) {
            layer.setStyle(getFeatureStyle(feature));
        }
    });

    layer.on('click', function(e) {
        if (e) {
            L.DomEvent.stopPropagation(e);
        }
        
        if (state.map) {
            try { state.map.closeTooltip(); } catch(err){}
        }

        if (state.currentTab === 'pulverizacao' && window.SprayControl) {
            if(window.SprayControl.selectFeature(feature,e))return;
            layer.closeTooltip();
            layer.bindPopup(window.SprayControl.popup(feature)).openPopup();
            return;
        }
        if (window.PlantingPlanning?.active(state)) {
            window.PlantingPlanning.open(state, feature, () => renderMap(false));
            return;
        }
        if (isPlantingAnalysisMode()) {
            layer.closeTooltip();
            layer.bindPopup(window.PlantingMaps.tooltip(state, feature)).openPopup();
            return;
        }
        if (state.currentTab === 'colheita') {
            HarvestView.select(state, feature);
            return;
        }

        if (isCalcarioMode()) {
            if (state.operationalMode === 'planejamento') {
                if (state.userRole === 'viewer') return;
                
                const p = feature.properties || {};
                PlanningManager.toggleTalhao(p.Fazenda, p.Campo, state.currentAno, state.currentCultura, state.currentProduto);
                updateMapStylesAndKPIs();
                updatePlanningBannerUI();
            } else {
                const shift = state.shiftPressed || e?.shiftKey || e?.originalEvent?.shiftKey || e?.originalEvent?.getModifierState?.('Shift');
                if (state.userRole !== 'viewer' && (shift || state.selectedFeatures.size)) TalhaoSelection.toggle(feature);
                else AdubacaoModal.open(feature);
            }
        } else {
            const p = feature.properties || {};
            const colheitaVal = p.data_inicio || p['Início Colheita'];
            const colheita = colheitaVal ? formatDateBR(colheitaVal) : HarvestImport.MISSING;
            const infoTitle = document.getElementById('info-title');
            const infoFaz = document.getElementById('info-fazenda');
            const infoGleba = document.getElementById('info-gleba');
            const infoArea = document.getElementById('info-area');
            const infoVar = document.getElementById('info-variedade');
            const infoCol = document.getElementById('info-colheita');
            const infoPanel = document.getElementById('info-panel');

            if (infoTitle) infoTitle.textContent = `Talhão: ${p.Campo || 'Sem nome'}`;
            const productivityLabel = document.getElementById('info-produtividade-label');
            if (productivityLabel) productivityLabel.textContent = feature.geometry?.type === 'Point' ? 'Produtividade neste ponto:' : 'Produtividade:';
            if (infoFaz) infoFaz.textContent = HarvestImport.display(p.Fazenda);
            if (infoGleba) infoGleba.textContent = HarvestImport.display(p.Gleba);
            if (infoArea) infoArea.textContent = HarvestImport.displayNumber(p.Area, 'ha');
            if (infoVar) infoVar.textContent = HarvestImport.display(p.Variedade);
            if (infoCol) infoCol.textContent = colheita;
            const harvestDetails = {
                'info-colheita-fim': p.data_fim ? formatDateBR(p.data_fim) : HarvestImport.MISSING,
                'info-colheita-safra': HarvestImport.display(p.safra),
                'info-produtividade': HarvestImport.displayNumber(p.produtividade, p.unidade_produtividade)
            };
            Object.entries(harvestDetails).forEach(([id, value]) => {
                const element = document.getElementById(id);
                if (element) element.textContent = value;
            });
            if (infoPanel) infoPanel.classList.remove('hidden');
        }
    });
}

// Atualização de estilos e KPIs sem destruir o GeoJSON Layer
function updateMapStylesAndKPIs() {
    if (window.FertilizerLogistics?.active(state)) { renderMap(false); return; }
    if (state.currentTab === 'pulverizacao') { renderMap(false); return; }
    if (isPlantingAnalysisMode()) { renderMap(false); return; }
    TalhaoSelection.updateUI();
    try {
        if (state.geojsonLayer) {
            state.geojsonLayer.setStyle(getFeatureStyle);
            state.geojsonLayer.eachLayer(layer => {
                if (layer.feature) {
                    bindTalhaoTooltip(layer, layer.feature);
                }
            });
        }
        
        if (state.geojsonData && isCalcarioMode()) {
            const filteredFeatures = state.geojsonData.features.filter(featureMatchesFilters);
            updateDashboardKPIs(filteredFeatures);
        }
        if (state.currentTab === 'plantio') {
            window.PlantingMaps?.refresh(state, []);
            window.PlantingMaps?.refreshLabels(state);
        }
    } catch (err) {
        console.error('Erro ao atualizar estilos/KPIs:', err);
    }
}

function renderMap(shouldFitBounds = true) {
    window.FertilizerLogistics?.clear();
    window.PlantingMaps?.clearLabels();
    window.AerialSpray?.refresh(state);
    state.selectedFeatures.clear();
    TalhaoSelection.updateUI();
    HarvestView.clear(state);
    if (state.geojsonLayer && state.map) {
        state.map.removeLayer(state.geojsonLayer);
        state.geojsonLayer = null;
    }
    
    const activeData = getActiveMapData();
    if (!activeData) {
        window.PlantingMaps?.refresh(state, []);
        return;
    }
    
    if (state.currentTab === 'aerea') {
        window.SprayControl?.refresh(state, []);
        ['calcario-filter-bar','calcario-dashboard','generic-op-bar','planning-banner-bar','info-panel'].forEach(id => document.getElementById(id)?.classList.add('hidden'));
        const count = document.getElementById('stats-count');
        if (count) count.textContent = '—';
        return;
    }
    if (state.currentTab === 'colheita') HarvestView.refreshFilters(state);
    const filteredFeatures = activeData.features.filter(featureMatchesFilters).filter(plantingProgressIncludes);
    window.PlantingMaps?.refresh(state, filteredFeatures);
    window.SprayControl?.refresh(state, filteredFeatures);
    if (window.FertilizerLogistics?.active(state)) {
        ['calcario-filter-bar', 'calcario-dashboard', 'generic-op-bar', 'planning-banner-bar', 'info-panel'].forEach(id => document.getElementById(id)?.classList.add('hidden'));
        const count = document.getElementById('stats-count');
        if (count) count.textContent = filteredFeatures.length;
        window.FertilizerLogistics.refresh(state, filteredFeatures, shouldFitBounds);
        return;
    }
    if (state.currentTab === 'pulverizacao') {
        document.getElementById('calcario-filter-bar')?.classList.remove('hidden');
        document.getElementById('calcario-dashboard')?.classList.add('hidden');
        document.getElementById('generic-op-bar')?.classList.add('hidden');
        document.getElementById('planning-banner-bar')?.classList.add('hidden');
        const count = document.getElementById('stats-count');
        if (count) count.textContent = filteredFeatures.length;
        if (!['mapa-pulverizacao','resumo-aplicacao'].includes(state.currentSubTab)) return;
    }
    
    const filteredData = {
        type: "FeatureCollection",
        features: filteredFeatures
    };
    
    const statsCount = document.getElementById('stats-count');
    if (statsCount) statsCount.textContent = state.currentTab === 'colheita'
        ? new Set(filteredFeatures.map(feature => JSON.stringify([feature.properties.Fazenda, feature.properties.Campo]))).size
        : filteredFeatures.length;
    
    const calcarioFilterBar = document.getElementById('calcario-filter-bar');
    const calcarioDashboard = document.getElementById('calcario-dashboard');
    const genericOpBar = document.getElementById('generic-op-bar');
    const planningBanner = document.getElementById('planning-banner-bar');
    const infoPanel = document.getElementById('info-panel');

    if (isCalcarioMode()) {
        if (calcarioFilterBar) calcarioFilterBar.classList.remove('hidden');
        if (calcarioDashboard) calcarioDashboard.classList.remove('hidden');
        if (genericOpBar) genericOpBar.classList.add('hidden');
        if (infoPanel) infoPanel.classList.add('hidden');
        updateDashboardKPIs(filteredFeatures);
        updatePlanningBannerUI();
    } else {
        if (calcarioFilterBar) calcarioFilterBar.classList.toggle('hidden', state.currentTab !== 'pulverizacao');
        if (calcarioDashboard) calcarioDashboard.classList.add('hidden');
        if (planningBanner) planningBanner.classList.add('hidden');
        
        if (genericOpBar) {
            genericOpBar.classList.toggle('hidden', state.currentTab === 'colheita' || state.currentTab === 'aerea' || state.currentTab === 'pulverizacao');
            const opCfg = OPERACOES_CONFIG[state.currentTab] || OPERACOES_CONFIG.colheita;
            const opIcon = document.getElementById('generic-op-icon');
            const opName = document.getElementById('generic-op-name');
            const opFaz = document.getElementById('generic-op-fazenda');
            const opCount = document.getElementById('generic-op-count');

            if (opIcon) {
                opIcon.className = opCfg.icon;
                opIcon.style.color = opCfg.color;
            }
            if (opName) opName.textContent = state.currentTab === 'colheita' ? HarvestView.scopeLabel(state) : `Operação: ${opCfg.name}`;
            if (opFaz) {
                const fazenda = state.currentFazenda === 'ALL' ? 'Todas as Fazendas' : `Fazenda ${state.currentFazenda}`;
                const gleba = state.currentGleba === 'ALL' ? 'Todas as Glebas' : `Gleba ${state.currentGleba}`;
                opFaz.textContent = state.currentTab === 'colheita' ? 'Milho • 2026' : `${fazenda} • ${gleba}`;
            }
            if (opCount) {
                const points = state.currentTab === 'colheita' && filteredFeatures.some(feature => feature.geometry.type === 'Point');
                const count = state.currentTab === 'colheita' ? new Set(filteredFeatures.map(HarvestView.fieldKey)).size : filteredFeatures.length;
                opCount.textContent = points ? `${filteredFeatures.length.toLocaleString('pt-BR')} pontos de amostra` : `${count} talhõe${count === 1 ? '' : 's'}`;
            }
        }
    }

    if (isPlantingAnalysisMode()) {
        calcarioFilterBar?.classList.remove('hidden');
        genericOpBar?.classList.add('hidden');
        infoPanel?.classList.add('hidden');
    }
    if (filteredFeatures.length === 0) return;
    
    state.geojsonLayer = L.geoJSON(filteredData, {
        style: getFeatureStyle,
        pointToLayer: (feature, latlng) => {
            if (!state.harvestRenderer) state.harvestRenderer = L.canvas({ padding: 0.5 });
            return L.circleMarker(latlng, { ...getFeatureStyle(feature), renderer: state.harvestRenderer });
        },
        onEachFeature: onEachFeature
    }).addTo(state.map);
    window.PlantingMaps?.refreshLabels(state);
    if (state.currentTab === 'colheita') HarvestView.showAll(state);
    
    updatePlanningBannerUI();
    if(state.map){
        const map=state.map,layer=state.geojsonLayer;
        const fit=()=>{
            if(state.geojsonLayer!==layer||state.map!==map)return;
            map.invalidateSize({pan:false});
            if(shouldFitBounds&&filteredFeatures.length){
                const bounds=layer.getBounds();
                if(bounds.isValid())map.fitBounds(bounds,{padding:[40,40],maxZoom:15,animate:false});
            }
        };
        fit();setTimeout(fit,120);setTimeout(fit,350);
    }
}

// ==========================================================================
// CÁLCULOS DO DASHBOARD OPERACIONAL DE CALCÁRIO (BASEADO NO PLANEJAMENTO REAL)
// ==========================================================================
function updateDashboardKPIs(features) {
    const {areaPlanejada,areaRealizada,areaConcluido,countConcluido,areaAndamentoTotal,areaAndamentoRealizada,countAndamento,areaNaoIniciado,countNaoIniciado} = OperationExport.summarize(features,
        f=>PlanningManager.isTalhaoPlanned(f.properties.Fazenda,f.properties.Campo,state.currentAno,state.currentCultura,state.currentProduto),
        f=>getTalhaoRecord(f.properties.Fazenda,f.properties.Campo,state.currentAno,state.currentCultura,state.currentProduto,f.properties.Area));

    const progressoPct = areaPlanejada > 0 ? (areaRealizada / areaPlanejada) * 100 : 0;
    const concluidoPct = areaPlanejada > 0 ? (areaConcluido / areaPlanejada) * 100 : 0;
    const andamentoPct = areaPlanejada > 0 ? (areaAndamentoTotal / areaPlanejada) * 100 : 0;
    const naoIniciadoPct = areaPlanejada > 0 ? (areaNaoIniciado / areaPlanejada) * 100 : 0;

    const setTxt = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.textContent = val;
    };

    setTxt('kpi-area-planejada', formatHectares(areaPlanejada));
    setTxt('kpi-area-realizada', formatHectares(areaRealizada));
    setTxt('kpi-progresso', `${progressoPct.toFixed(1)}%`);
    setTxt('kpi-progresso-sub', `${formatHectares(areaRealizada)} de ${formatHectares(areaPlanejada)} ${isPlantioMode() ? 'plantados' : 'aplicados'}`);

    setTxt('progress-total-badge', `${progressoPct.toFixed(1)}% Realizado`);
    
    const segC = document.getElementById('seg-concluido');
    const segA = document.getElementById('seg-andamento');
    const segN = document.getElementById('seg-nao-iniciado');
    if (segC) segC.style.width = `${concluidoPct.toFixed(1)}%`;
    if (segA) segA.style.width = `${andamentoPct.toFixed(1)}%`;
    if (segN) segN.style.width = `${naoIniciadoPct.toFixed(1)}%`;

    setTxt('sum-concluido-ha', formatHectares(areaConcluido));
    setTxt('sum-concluido-pct', `(${concluidoPct.toFixed(1)}%)`);
    setTxt('sum-concluido-count', `${countConcluido} talhõe${countConcluido === 1 ? '' : 's'}`);

    setTxt('sum-andamento-ha', formatHectares(areaAndamentoRealizada));
    setTxt('sum-andamento-pct', `(${((areaAndamentoRealizada / (areaPlanejada || 1)) * 100).toFixed(1)}%)`);
    setTxt('sum-andamento-count', `${countAndamento} talhõe${countAndamento === 1 ? '' : 's'}`);

    setTxt('sum-nao-iniciado-ha', formatHectares(areaNaoIniciado));
    setTxt('sum-nao-iniciado-pct', `(${naoIniciadoPct.toFixed(1)}%)`);
    setTxt('sum-nao-iniciado-count', `${countNaoIniciado} talhõe${countNaoIniciado === 1 ? '' : 's'}`);

    updatePlanningBannerUI();
}

function updatePlanningBannerUI() {
    const banner = document.getElementById('planning-banner-bar');
    if (!banner) return;

    if (state.operationalMode === 'planejamento' && state.userRole === 'editor' && isCalcarioMode()) {
        banner.classList.remove('hidden');
    } else {
        banner.classList.add('hidden');
    }

    const prodTitle = document.getElementById('plan-prod-title');
    if (prodTitle) prodTitle.textContent = state.currentProduto;

    if (!state.geojsonData) return;
    const filteredFeatures = state.geojsonData.features.filter(featureMatchesFilters);

    
    let totalHa = 0;
    let count = 0;
    filteredFeatures.forEach(f => {
        if (PlanningManager.isTalhaoPlanned(f.properties?.Fazenda, f.properties?.Campo, state.currentAno, state.currentCultura, state.currentProduto)) {
            totalHa += parseFloat(f.properties?.Area) || 0;
            count++;
        }
    });

    const banHa = document.getElementById('plan-banner-ha');
    const banCount = document.getElementById('plan-banner-count');
    if (banHa) banHa.textContent = formatHectares(totalHa);
    if (banCount) banCount.textContent = `(${count} talhõe${count === 1 ? '' : 's'})`;
}

function formatHectares(num) {
    if (isNaN(num)) return '0 ha';
    return num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ha';
}

function formatDateBR(dateValue) {
    if (!dateValue) return 'Não informada';
    const parts = String(dateValue).split('-');
    if (parts.length !== 3) return String(dateValue);
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function escapeHtml(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#039;');
}

// ==========================================================================
// CONTROLADOR MODULAR DO POP-UP DE ADUBAÇÃO (RECONSTRUÍDO DO ZERO)
// ==========================================================================
const AdubacaoModal = {
    elements: {},
    currentFeature: null,
    currentFeatures: [],
    currentRecords: [],
    currentRecord: null,
    currentArea: 0,
    currentStatus: 'nao_iniciado',
    currentProgressMode: 'percentual',

    init() {
        this.cacheDom();
        this.bindEvents();
    },

    cacheDom() {
        this.elements.backdrop = document.getElementById('adubacao-modal-backdrop');
        this.elements.title = document.getElementById('adubacao-modal-title');
        this.elements.tagText = document.getElementById('adubacao-modal-tag-text');
        this.elements.cadastralFazenda = document.getElementById('cadastral-fazenda');
        this.elements.cadastralGleba = document.getElementById('cadastral-gleba');
        this.elements.cadastralTalhao = document.getElementById('cadastral-talhao');
        this.elements.cadastralArea = document.getElementById('cadastral-area');
        this.elements.cadastralAno = document.getElementById('cadastral-ano');
        this.elements.cadastralCultura = document.getElementById('cadastral-cultura');
        this.elements.cadastralProduto = document.getElementById('cadastral-produto');
        this.elements.cadastralVariedadeSemente = document.getElementById('cadastral-variedade-semente');
        this.elements.cadastralDataPlantio = document.getElementById('cadastral-data-plantio');
        
        this.elements.viewerView = document.getElementById('adubacao-viewer-view');
        this.elements.viewerBadge = document.getElementById('viewer-status-badge');
        this.elements.viewerTime = document.getElementById('viewer-status-time');
        this.elements.viewerProgresso = document.getElementById('viewer-detail-progresso');
        this.elements.viewerRowTaxa = document.getElementById('viewer-row-taxa');
        this.elements.viewerTaxa = document.getElementById('viewer-detail-taxa');
        this.elements.viewerVariedadeSemente = document.getElementById('viewer-detail-variedade-semente');
        this.elements.viewerDataPlantio = document.getElementById('viewer-detail-data-plantio');
        this.elements.btnFecharViewer = document.getElementById('btn-fechar-adubacao-viewer');

        this.elements.formEdit = document.getElementById('form-adubacao-edit');
        this.elements.statusCards = document.querySelectorAll('.status-card');
        this.elements.dynamicPanel = document.getElementById('adubacao-dynamic-panel');
        this.elements.condConcluido = document.getElementById('cond-block-concluido');
        this.elements.condAndamento = document.getElementById('cond-block-andamento');
        this.elements.condNaoIniciado = document.getElementById('cond-block-nao-iniciado');
        this.elements.inputTaxa = document.getElementById('input-taxa-adubacao');
        this.elements.seedCombobox = document.getElementById('seed-combobox');
        this.elements.inputVariedadeSemente = document.getElementById('input-variedade-semente');
        this.elements.inputDataPlantio = document.getElementById('input-data-plantio');
        this.elements.listaVariedadesSemente = document.getElementById('lista-variedades-semente');
        this.elements.btnToggleVariedades = document.getElementById('btn-toggle-variedades');
        this.elements.radiosProgressMode = document.querySelectorAll('input[name="adubacao-progress-mode"]');
        this.elements.fieldGroupPct = document.getElementById('field-group-pct');
        this.elements.fieldGroupHa = document.getElementById('field-group-ha');
        this.elements.inputPct = document.getElementById('input-pct-adubacao');
        this.elements.inputHa = document.getElementById('input-ha-adubacao');
        this.elements.previewCalcHa = document.getElementById('preview-calc-ha');
        this.elements.previewTotalHa = document.getElementById('preview-total-ha');
        this.elements.previewCalcPct = document.getElementById('preview-calc-pct');

        this.elements.errorBox = document.getElementById('adubacao-form-error');
        this.elements.errorText = document.getElementById('adubacao-error-text');
        this.elements.historyAccordion = document.getElementById('history-accordion');
        this.elements.btnToggleHistory = document.getElementById('btn-toggle-history');
        this.elements.historyList = document.getElementById('adubacao-history-list');

        this.elements.btnClose = document.getElementById('btn-close-adubacao-modal');
        this.elements.btnCancel = document.getElementById('btn-cancel-adubacao');
        this.elements.btnSave = document.getElementById('btn-save-adubacao');
    },

    bindEvents() {
        if (this.elements.btnClose) {
            this.elements.btnClose.addEventListener('click', () => this.close());
        }
        if (this.elements.btnCancel) {
            this.elements.btnCancel.addEventListener('click', () => this.close());
        }
        if (this.elements.btnFecharViewer) {
            this.elements.btnFecharViewer.addEventListener('click', () => this.close());
        }
        if (this.elements.backdrop) {
            this.elements.backdrop.addEventListener('click', (e) => {
                if (!e.target.closest('.seed-combobox')) this.hideVariedadeSuggestions();
                if (e.target.id === 'adubacao-modal-backdrop') {
                    this.close();
                }
            });
        }

        if (this.elements.inputVariedadeSemente) {
            this.elements.inputVariedadeSemente.addEventListener('focus', () => {
                this.showVariedadeSuggestions();
            });
            this.elements.inputVariedadeSemente.addEventListener('input', () => {
                this.showVariedadeSuggestions(this.elements.inputVariedadeSemente.value);
            });
            this.elements.inputVariedadeSemente.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') {
                    this.hideVariedadeSuggestions();
                } else if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    this.showVariedadeSuggestions(this.elements.inputVariedadeSemente.value);
                    this.elements.listaVariedadesSemente?.querySelector('.seed-suggestion-item')?.focus();
                }
            });
        }

        if (this.elements.btnToggleVariedades) {
            this.elements.btnToggleVariedades.addEventListener('click', () => {
                const isOpen = this.elements.seedCombobox?.classList.contains('open');
                if (isOpen) this.hideVariedadeSuggestions();
                else this.showVariedadeSuggestions(this.elements.inputVariedadeSemente?.value || '');
            });
        }

        if (this.elements.listaVariedadesSemente) {
            this.elements.listaVariedadesSemente.addEventListener('click', (e) => {
                const item = e.target.closest('.seed-suggestion-item');
                if (item && item.dataset.value) this.selectVariedade(item.dataset.value);
            });
        }

        // Seleção de Status
        this.elements.statusCards.forEach(card => {
            card.addEventListener('click', () => {
                const st = card.dataset.status;
                if (st) {
                    this.setStatus(st);
                }
            });
        });

        // Alternância do Tipo de Progresso
        this.elements.radiosProgressMode.forEach(radio => {
            radio.addEventListener('change', (e) => {
                this.setProgressMode(e.target.value);
            });
        });

        // Cálculo dinâmico em tempo real
        if (this.elements.inputPct) {
            this.elements.inputPct.addEventListener('input', () => {
                this.updatePreviewFromPct();
            });
        }
        if (this.elements.inputHa) {
            this.elements.inputHa.addEventListener('input', () => {
                this.updatePreviewFromHa();
            });
        }

        // Toggle do Histórico
        if (this.elements.btnToggleHistory) {
            this.elements.btnToggleHistory.addEventListener('click', () => {
                if (this.elements.historyAccordion) {
                    this.elements.historyAccordion.classList.toggle('expanded');
                }
            });
        }

        // Submissão
        if (this.elements.formEdit) {
            this.elements.formEdit.addEventListener('submit', (e) => {
                e.preventDefault();
                this.save();
            });
        }
    },

    populateVariedadeSuggestions(filterText = '') {
        if (!this.elements.listaVariedadesSemente) return;
        const variedades = new Set(window.PlantingPlanning?.varieties(state, state.currentCultura) || []);
        // Preserve the original soybean catalogue; other cultures use their own registrations.
        if (SharedSeedCatalog.normalize(state.currentCultura) === 'soja') {
            const catalog = [...(window.SeedCycleCatalog?.rows || [])];
            Object.values(getAllRecords()).filter(row=>row.variedadeSemente).forEach(row=>catalog.push({variety_name:row.variedadeSemente,culture:row.cultura}));
            (state.cloudStore?.getPlanDetails?.() || []).filter(row=>row.operationType==='plantio' && row.gleba===window.PlantingPlanning?.scope).forEach(row=>(row.plannedFields || []).forEach(field=>catalog.push({variety_name:field.variedadePlanejada,culture:field.culturaPlanejada})));
            state.sharedSeedVarieties.forEach(name => {
                const registered = catalog.filter(row => SharedSeedCatalog.normalize(row.variety_name) === SharedSeedCatalog.normalize(name));
                if (!registered.length || registered.some(row => SharedSeedCatalog.normalize(row.culture) === 'soja')) variedades.add(name);
            });
        }

        const normalizedFilter = SharedSeedCatalog.normalize(filterText).normalize('NFD').replace(/[\u0300-\u036f\s]/g, '');
        const unique = new Map();
        variedades.forEach(variedade => {
            if (window.SeedCycleCatalog?.isExcluded(variedade, state.currentCultura)) return;
            const key = SharedSeedCatalog.normalize(variedade).normalize('NFD').replace(/[\u0300-\u036f\s]/g, '');
            if (key && !unique.has(key)) unique.set(key, variedade);
        });
        const filtered = Array.from(unique.values())
            .sort((a, b) => a.localeCompare(b, 'pt-BR'))
            .filter(variedade => !normalizedFilter || SharedSeedCatalog.normalize(variedade).normalize('NFD').replace(/[\u0300-\u036f\s]/g, '').includes(normalizedFilter));

        this.elements.listaVariedadesSemente.innerHTML = '';
        if (!filtered.length) {
            const empty = document.createElement('div');
            empty.className = 'seed-suggestions-empty';
            empty.textContent = normalizedFilter
                ? 'Nenhuma variedade encontrada. Você pode cadastrar uma nova digitando o nome.'
                : 'Nenhuma variedade cadastrada ainda.';
            this.elements.listaVariedadesSemente.appendChild(empty);
            return;
        }

        filtered.forEach(variedade => {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'seed-suggestion-item';
            item.dataset.value = variedade;
            item.setAttribute('role', 'option');
            item.textContent = variedade;
            this.elements.listaVariedadesSemente.appendChild(item);
        });
    },

    showVariedadeSuggestions(filterText = '') {
        if (!isPlantioMode() || !this.elements.listaVariedadesSemente) return;
        this.populateVariedadeSuggestions(filterText);
        this.elements.listaVariedadesSemente.classList.remove('hidden');
        this.elements.seedCombobox?.classList.add('open');
        this.elements.inputVariedadeSemente?.setAttribute('aria-expanded', 'true');
    },

    hideVariedadeSuggestions() {
        this.elements.listaVariedadesSemente?.classList.add('hidden');
        this.elements.seedCombobox?.classList.remove('open');
        this.elements.inputVariedadeSemente?.setAttribute('aria-expanded', 'false');
    },

    selectVariedade(variedade) {
        if (this.elements.inputVariedadeSemente) {
            this.elements.inputVariedadeSemente.value = variedade;
            this.elements.inputVariedadeSemente.focus();
        }
        this.hideVariedadeSuggestions();
    },

    open(feature) {
        const features = Array.isArray(feature) ? feature : [feature];
        feature = features[0];
        if (!feature || !feature.properties) return;

        this.cacheDom();

        const p = feature.properties;
        const campo = p.Campo || 'Sem nome';
        const fazenda = p.Fazenda || 'N/A';
        const gleba = p.Gleba || 'N/A';
        const area = parseFloat(p.Area) || 0;

        this.currentFeature = feature;
        this.currentArea = area;
        this.currentRecord = getTalhaoRecord(fazenda, campo, state.currentAno, state.currentCultura, state.currentProduto, area);
        this.currentFeatures = features;
        this.currentRecords = features.map(item => {
            const props = item.properties;
            return getTalhaoRecord(props.Fazenda, props.Campo, state.currentAno, state.currentCultura, state.currentProduto, props.Area);
        });
        const bulk = features.length > 1;
        if (bulk) {
            this.currentArea = features.reduce((sum, item) => sum + (parseFloat(item.properties.Area) || 0), 0);
            const common = key => this.currentRecords.every(record => record[key] === this.currentRecords[0][key]) ? this.currentRecords[0][key] : '';
            this.currentRecord = {
                ...this.currentRecord,
                status: common('status'), tipoProgresso: 'percentual',
                taxaAplicada: common('taxaAplicada'), variedadeSemente: common('variedadeSemente'),
                dataPlantio: common('dataPlantio'), percentualRealizado: common('percentualRealizado'), areaRealizada: '', historico: []
            };
        }
        const variedadeSemente = this.currentRecord.variedadeSemente || (isPlantioMode() ? window.PlantingPlanning?.assignment(state,feature)?.variedadePlanejada : '') || p.Variedade || '';
        const dataPlantio = this.currentRecord.dataPlantio || '';

        state.selectedFeature = feature;
        state.selectedTalhaoRecord = this.currentRecord;

        this.hideError();

        // Dados cadastrais
        if (this.elements.title) this.elements.title.textContent = `Talhão: ${campo}`;
        if (this.elements.cadastralFazenda) this.elements.cadastralFazenda.textContent = fazenda;
        if (this.elements.cadastralGleba) this.elements.cadastralGleba.textContent = gleba;
        if (this.elements.cadastralTalhao) this.elements.cadastralTalhao.textContent = campo;
        if (this.elements.cadastralArea) this.elements.cadastralArea.textContent = `${area.toFixed(2)} ha`;
        if (this.elements.previewTotalHa) this.elements.previewTotalHa.textContent = `${area.toFixed(2)} ha`;
        if (this.elements.cadastralAno) this.elements.cadastralAno.textContent = state.currentAno;
        if (this.elements.cadastralCultura) this.elements.cadastralCultura.textContent = state.currentCultura;
        if (this.elements.cadastralProduto) this.elements.cadastralProduto.textContent = isPlantioMode() ? 'Plantio' : state.currentProduto;
        if (this.elements.cadastralVariedadeSemente) this.elements.cadastralVariedadeSemente.textContent = variedadeSemente || 'Não informada';
        if (this.elements.cadastralDataPlantio) this.elements.cadastralDataPlantio.textContent = formatDateBR(dataPlantio);
        this.populateVariedadeSuggestions();
        const bulkHelp = document.getElementById('operation-bulk-help');
        if (bulkHelp) bulkHelp.classList.toggle('hidden', !bulk);
        if (this.elements.historyAccordion) this.elements.historyAccordion.classList.toggle('hidden', bulk);
        if (bulk) {
            this.elements.title.textContent = `Atualizar ${features.length} talhões`;
            const unique = key => [...new Set(features.map(item => item.properties[key] || 'N/A'))].join(', ');
            this.elements.cadastralFazenda.textContent = unique('Fazenda');
            this.elements.cadastralGleba.textContent = unique('Gleba');
            this.elements.cadastralTalhao.textContent = unique('Campo');
            this.elements.cadastralArea.textContent = `${this.currentArea.toFixed(2)} ha`;
            this.elements.previewTotalHa.textContent = `${this.currentArea.toFixed(2)} ha`;
            this.elements.cadastralVariedadeSemente.textContent = this.currentRecord.variedadeSemente || 'Valores diferentes ou não informados';
            this.elements.cadastralDataPlantio.textContent = this.currentRecord.dataPlantio ? formatDateBR(this.currentRecord.dataPlantio) : 'Valores diferentes ou não informados';
        }

        // Histórico
        this.renderHistory([]);
        if (this.currentFeatures.length === 1 && state.cloudStore) {
            const openedRecord = this.currentRecord;
            state.cloudStore.history(openedRecord).then(history => {
                if (this.currentRecord === openedRecord) this.renderHistory(history);
            }).catch(() => {
                if (this.currentRecord === openedRecord && this.elements.historyList) this.elements.historyList.textContent = 'Não foi possível consultar o histórico no banco.';
            });
        }
        if (this.elements.historyAccordion) {
            this.elements.historyAccordion.classList.remove('expanded');
        }

        const isViewer = (state.userRole === 'viewer');

        if (isViewer) {
            if (this.elements.tagText) this.elements.tagText.textContent = isPlantioMode() ? 'CONSULTA DE PLANTIO' : 'CONSULTA DE APLICAÇÃO';
            if (this.elements.viewerView) {
                this.elements.viewerView.classList.remove('hidden');
                this.elements.viewerView.style.display = 'flex';
            }
            if (this.elements.formEdit) {
                this.elements.formEdit.classList.add('hidden');
                this.elements.formEdit.style.display = 'none';
            }
            this.renderViewerMode();
        } else {
            if (this.elements.tagText) this.elements.tagText.textContent = isPlantioMode() ? 'ATUALIZAR PLANTIO' : 'ATUALIZAR APLICAÇÃO';
            if (this.elements.viewerView) {
                this.elements.viewerView.classList.add('hidden');
                this.elements.viewerView.style.display = 'none';
            }
            if (this.elements.formEdit) {
                this.elements.formEdit.classList.remove('hidden');
                this.elements.formEdit.style.display = 'flex';
            }
            this.renderEditorMode();
            if (bulk && !this.currentRecord.status) this.setStatus('');
        }

        if (this.elements.backdrop) {
            this.elements.backdrop.classList.remove('hidden');
            this.elements.backdrop.style.display = 'flex';
        }
    },

    renderViewerMode() {
        const rec = this.currentRecord;
        const st = rec.status || 'nao_iniciado';

        if (this.elements.viewerBadge) {
            this.elements.viewerBadge.className = `viewer-status-badge badge-${st.replace('_', '-')}`;
            if (st === 'concluido') this.elements.viewerBadge.textContent = '🟢 Concluído';
            else if (st === 'em_andamento') this.elements.viewerBadge.textContent = '🟠 Em Andamento';
            else this.elements.viewerBadge.textContent = '🔴 Não Iniciado';
        }

        if (this.elements.viewerTime) {
            this.elements.viewerTime.textContent = rec.ultimaAlteracao ? `Atualizado em ${new Date(rec.ultimaAlteracao).toLocaleString('pt-BR')}` : 'Sem registros';
        }

        if (this.elements.viewerProgresso) {
            if (st === 'concluido') {
                this.elements.viewerProgresso.textContent = `100% (${this.currentArea.toFixed(2)} ha)`;
            } else if (st === 'em_andamento') {
                this.elements.viewerProgresso.textContent = `${rec.percentualRealizado || 0}% (${(rec.areaRealizada || 0).toFixed(2)} ha)`;
            } else {
                this.elements.viewerProgresso.textContent = `0% (0.00 ha de ${this.currentArea.toFixed(2)} ha)`;
            }
        }

        if (this.elements.viewerRowTaxa) {
            if (st === 'concluido' && !isPlantioMode()) {
                this.elements.viewerRowTaxa.style.display = 'flex';
                if (this.elements.viewerTaxa) this.elements.viewerTaxa.textContent = rec.taxaAplicada ? `${rec.taxaAplicada} t/ha` : 'Não informada';
            } else {
                this.elements.viewerRowTaxa.style.display = 'none';
            }
        }

        if (this.elements.viewerVariedadeSemente) {
            this.elements.viewerVariedadeSemente.textContent = rec.variedadeSemente || this.currentFeature?.properties?.Variedade || 'Não informada';
        }
        if (this.elements.viewerDataPlantio) {
            this.elements.viewerDataPlantio.textContent = formatDateBR(rec.dataPlantio);
        }
    },

    renderEditorMode() {
        const rec = this.currentRecord;
        const initialStatus = rec.status || 'nao_iniciado';
        const initialMode = rec.tipoProgresso || 'percentual';

        if (this.elements.inputTaxa) this.elements.inputTaxa.value = (rec.taxaAplicada != null) ? rec.taxaAplicada : '';
        if (this.elements.inputVariedadeSemente) {
            this.elements.inputVariedadeSemente.value = rec.variedadeSemente || (this.currentFeatures.length === 1 ? this.currentFeature?.properties?.Variedade : '') || '';
        }
        if (this.elements.inputDataPlantio) this.elements.inputDataPlantio.value = rec.dataPlantio || '';
        if (this.elements.inputPct) this.elements.inputPct.value = (rec.percentualRealizado != null && rec.percentualRealizado > 0) ? rec.percentualRealizado : '';
        if (this.elements.inputHa) this.elements.inputHa.value = (rec.areaRealizada != null && rec.areaRealizada > 0) ? rec.areaRealizada : '';

        this.elements.radiosProgressMode.forEach(r => {
            r.checked = (r.value === initialMode);
        });

        this.currentProgressMode = initialMode;
        this.setStatus(initialStatus);
    },

    setStatus(status) {
        this.currentStatus = status;
        this.hideError();

        this.elements.statusCards.forEach(card => {
            card.classList.toggle('active', card.dataset.status === status);
        });

        if (this.elements.condConcluido) this.elements.condConcluido.classList.add('hidden');
        if (this.elements.condAndamento) this.elements.condAndamento.classList.add('hidden');
        if (this.elements.condNaoIniciado) this.elements.condNaoIniciado.classList.add('hidden');

        if (status === 'concluido') {
            if (this.elements.condConcluido && !isPlantioMode()) this.elements.condConcluido.classList.remove('hidden');
        } else if (status === 'em_andamento') {
            if (this.elements.condAndamento) this.elements.condAndamento.classList.remove('hidden');
            this.setProgressMode(this.currentProgressMode);
        } else if (status === 'nao_iniciado') {
            if (this.elements.condNaoIniciado) this.elements.condNaoIniciado.classList.remove('hidden');
        }
    },

    setProgressMode(mode) {
        this.currentProgressMode = mode;
        this.hideError();

        if (mode === 'percentual') {
            if (this.elements.fieldGroupPct) this.elements.fieldGroupPct.classList.remove('hidden');
            if (this.elements.fieldGroupHa) this.elements.fieldGroupHa.classList.add('hidden');
            this.updatePreviewFromPct();
        } else {
            if (this.elements.fieldGroupPct) this.elements.fieldGroupPct.classList.add('hidden');
            if (this.elements.fieldGroupHa) this.elements.fieldGroupHa.classList.remove('hidden');
            this.updatePreviewFromHa();
        }
    },

    updatePreviewFromPct() {
        const val = this.elements.inputPct ? (parseFloat(this.elements.inputPct.value) || 0) : 0;
        const calcHa = (this.currentArea * (val / 100)).toFixed(2);
        if (this.elements.previewCalcHa) this.elements.previewCalcHa.textContent = `${calcHa} ha`;
    },

    updatePreviewFromHa() {
        const val = this.elements.inputHa ? (parseFloat(this.elements.inputHa.value) || 0) : 0;
        const calcPct = this.currentArea > 0 ? ((val * this.currentFeatures.length / this.currentArea) * 100).toFixed(1) : '0.0';
        if (this.elements.previewCalcPct) this.elements.previewCalcPct.textContent = `${calcPct}%`;
    },

    renderHistory(historico) {
        if (!this.elements.historyList) return;
        if (!Array.isArray(historico) || historico.length === 0) {
            this.elements.historyList.innerHTML = '<p class="history-empty-msg">Nenhuma alteração registrada ainda para este talhão.</p>';
            return;
        }

        this.elements.historyList.innerHTML = '';
        [...historico].reverse().forEach(item => {
            if (!item) return;
            const div = document.createElement('div');
            div.className = 'history-record-item';
            const meta = document.createElement('span');
            meta.className = 'history-record-meta';
            meta.textContent = `${item.data || ''} • ${item.usuario || ''}`;

            const detail = document.createElement('span');
            detail.className = 'history-record-detail';
            const status = document.createElement('strong');
            status.textContent = item.status || '';
            detail.appendChild(status);
            detail.appendChild(document.createTextNode(` — ${item.detalhe || ''}`));

            div.append(meta, detail);
            this.elements.historyList.appendChild(div);
        });
    },

    showError(msg) {
        if (this.elements.errorText) this.elements.errorText.textContent = msg;
        if (this.elements.errorBox) this.elements.errorBox.classList.remove('hidden');
    },

    hideError() {
        if (this.elements.errorBox) this.elements.errorBox.classList.add('hidden');
    },

    close() {
        if (this.saving) return;
        try {
            if (this.elements && this.elements.backdrop) {
                this.elements.backdrop.classList.add('hidden');
                this.elements.backdrop.style.display = 'none';
            }

            this.currentFeature = null;
            this.currentRecord = null;
            this.currentFeatures = [];
            this.currentRecords = [];
            state.selectedFeature = null;
            state.selectedTalhaoRecord = null;
            this.hideError();
            this.hideVariedadeSuggestions();

            if (this.elements && this.elements.formEdit) this.elements.formEdit.reset();
            if (this.elements && this.elements.inputTaxa) this.elements.inputTaxa.value = '';
            if (this.elements && this.elements.inputVariedadeSemente) this.elements.inputVariedadeSemente.value = '';
            if (this.elements && this.elements.inputDataPlantio) this.elements.inputDataPlantio.value = '';
            if (this.elements && this.elements.inputPct) this.elements.inputPct.value = '';
            if (this.elements && this.elements.inputHa) this.elements.inputHa.value = '';
            if (this.elements && this.elements.historyAccordion) this.elements.historyAccordion.classList.remove('expanded');

            if (state.map) {
                try { state.map.closeTooltip(); } catch(e){}
            }
        } catch(e) {
            console.warn('Aviso ao fechar modal de adubação:', e);
        }
    },

    async save() {
        if (this.saving) return;
        if (state.userRole === 'viewer' || !this.currentRecord) {
            this.close();
            return;
        }

        const status = this.currentStatus;
        if (!STATUS_COLORS[status]) {
            this.showError('Selecione o status que será aplicado aos talhões selecionados.');
            return;
        }
        const totalArea = this.currentArea;
        let taxaAplicada = null;
        let areaRealizada = 0;
        let percentualRealizado = 0;
        let tipoProgresso = this.currentProgressMode;
        let historicoDetalhe = '';
        let variedadeSemente = this.currentRecord.variedadeSemente || '';
        let dataPlantio = this.currentRecord.dataPlantio || '';

        if (isPlantioMode()) {
            variedadeSemente = this.elements.inputVariedadeSemente ? this.elements.inputVariedadeSemente.value.trim() : '';
            dataPlantio = this.elements.inputDataPlantio ? this.elements.inputDataPlantio.value : '';

            if (status !== 'nao_iniciado' && !variedadeSemente) {
                this.showError('Informe a variedade da semente utilizada neste talhão.');
                return;
            }
            if (status !== 'nao_iniciado' && !dataPlantio) {
                this.showError('Informe a data em que o plantio foi realizado neste talhão.');
                return;
            }
        }

        if (status === 'concluido') {
            if (!isPlantioMode()) {
                const taxaVal = this.elements.inputTaxa ? parseFloat(this.elements.inputTaxa.value) : NaN;
                if (!Number.isFinite(taxaVal) || taxaVal <= 0) {
                    this.showError('A Taxa Aplicada (t/ha) é obrigatória para talhões concluídos e deve ser maior que zero.');
                    return;
                }
                taxaAplicada = taxaVal;
            }
            areaRealizada = totalArea;
            percentualRealizado = 100;
            historicoDetalhe = isPlantioMode()
                ? 'Plantio marcado como 100% concluído'
                : `Taxa aplicada: ${taxaAplicada} t/ha (100% concluído)`;

        } else if (status === 'em_andamento') {
            if (tipoProgresso === 'percentual') {
                const pctVal = this.elements.inputPct ? parseFloat(this.elements.inputPct.value) : NaN;
                if (!Number.isFinite(pctVal) || pctVal <= 0 || pctVal >= 100) {
                    this.showError('O percentual de progresso deve ser um valor entre 0,1% e 99,9%.');
                    return;
                }
                percentualRealizado = pctVal;
                areaRealizada = parseFloat((totalArea * (pctVal / 100)).toFixed(2));
                historicoDetalhe = `Progresso informado: ${pctVal}% (${areaRealizada} ha)`;
            } else {
                const haVal = this.elements.inputHa ? parseFloat(this.elements.inputHa.value) : NaN;
                if (!Number.isFinite(haVal) || haVal <= 0) {
                    this.showError('A área concluída em hectares deve ser maior que zero.');
                    return;
                }
                if (haVal > totalArea) {
                    this.showError(`A área concluída (${haVal} ha) não pode exceder a área total do talhão (${totalArea} ha).`);
                    return;
                }
                areaRealizada = haVal;
                percentualRealizado = totalArea > 0 ? parseFloat(((haVal / totalArea) * 100).toFixed(1)) : 0;
                historicoDetalhe = `Área informada: ${haVal} ha (${percentualRealizado}%)`;
            }
        } else {
            areaRealizada = 0;
            percentualRealizado = 0;
            historicoDetalhe = `${getCurrentOperationLabel()} marcado como Não Iniciado`;
        }

        if (isPlantioMode()) {
            const dadosPlantio = [];
            if (variedadeSemente) dadosPlantio.push(`Variedade: ${variedadeSemente}`);
            if (dataPlantio) dadosPlantio.push(`Data do plantio: ${formatDateBR(dataPlantio)}`);
            if (dadosPlantio.length) historicoDetalhe += ` • ${dadosPlantio.join(' • ')}`;
        }

        const now = new Date();
        const historyEntry = {
            data: now.toLocaleString('pt-BR'),
            usuario: `${state.currentUser} (Editor)`,
            status: status === 'concluido' ? 'Concluído' : (status === 'em_andamento' ? 'Em Andamento' : 'Não Iniciado'),
            detalhe: historicoDetalhe
        };

        const updatedRecords = this.currentRecords.map((record, index) => {
            const areaTotal = parseFloat(this.currentFeatures[index].properties.Area) || 0;
            const completedArea = status === 'concluido' ? areaTotal : status === 'em_andamento'
                ? (tipoProgresso === 'hectares' ? areaRealizada : parseFloat((areaTotal * percentualRealizado / 100).toFixed(2))) : 0;
            const completedPct = status === 'concluido' ? 100 : status === 'em_andamento'
                ? (tipoProgresso === 'hectares' ? (areaTotal > 0 ? parseFloat((completedArea / areaTotal * 100).toFixed(1)) : 0) : percentualRealizado) : 0;
            return {
                ...record,
                areaTotal,
                status: status,
                areaRealizada: completedArea,
                percentualRealizado: completedPct,
                taxaAplicada: taxaAplicada,
                variedadeSemente: variedadeSemente,
                dataPlantio: dataPlantio,
                tipoProgresso: tipoProgresso,
                usuario: state.currentUser,
                ultimaAlteracao: now.toISOString(),
                historico: [...(Array.isArray(record.historico) ? record.historico : []), {
                    ...historyEntry,
                    detalhe: status === 'em_andamento' ? `${historicoDetalhe} • Neste talhão: ${completedArea} ha (${completedPct}%)` : historicoDetalhe
                }]
            };
        });
        if (status === 'em_andamento' && tipoProgresso === 'hectares') {
            const exceeded = updatedRecords.find(record => record.areaRealizada > record.areaTotal);
            if (exceeded) {
                this.showError(`A área informada é aplicada a cada talhão e excede a área de ${exceeded.campo} (${exceeded.areaTotal} ha). Use percentual ou reduza os hectares.`);
                return;
            }
        }
        this.saving = true;
        if (this.elements.btnSave) this.elements.btnSave.disabled = true;
        try {
            if (!state.cloudStore) throw new Error('A conexão com o banco está indisponível.');
            await state.cloudStore.saveRecords(updatedRecords, state.currentTab);
        } catch (error) {
            this.showError(error.message || 'Não foi possível salvar no banco. A alteração não foi confirmada.');
            return;
        } finally {
            this.saving = false;
            if (this.elements.btnSave) this.elements.btnSave.disabled = false;
        }
        if (isPlantioMode() && variedadeSemente) {
            SharedSeedCatalog.add(variedadeSemente);
        }
        this.close();
        TalhaoSelection.clear();
    }
};

// ==========================================================================
// GESTÃO DE PRODUTOS, SAFRAS & CULTURAS
// ==========================================================================
function openProdutoModal() {
    if (state.userRole === 'viewer') return;
    const input = document.getElementById('input-nome-produto');
    if (input) input.value = '';
    const err = document.getElementById('produto-error-alert');
    if (err) err.classList.add('hidden');
    const backdrop = document.getElementById('produto-modal-backdrop');
    if (backdrop) {
        backdrop.classList.remove('hidden');
        backdrop.style.display = 'flex';
    }
}

function handleNovoProdutoSubmit(e) {
    e.preventDefault();
    if (state.userRole === 'viewer') return;

    const input = document.getElementById('input-nome-produto');
    const nome = input ? input.value.trim() : '';

    if (!nome) return;

    const exists = state.produtos.some(p => p.toLowerCase() === nome.toLowerCase());
    if (exists) {
        const err = document.getElementById('produto-error-alert');
        if (err) {
            err.classList.remove('hidden');
            err.style.display = 'flex';
        }
        return;
    }

    state.produtos.push(nome);
    saveListsToStorage();
    state.currentProduto = nome;
    populateDropdowns();

    const backdrop = document.getElementById('produto-modal-backdrop');
    if (backdrop) {
        backdrop.classList.add('hidden');
        backdrop.style.display = 'none';
    }
    updateMapStylesAndKPIs();
}

function openAnoModal() {
    if (state.userRole === 'viewer') return;
    const input = document.getElementById('input-novo-ano');
    if (input) input.value = '';
    const err = document.getElementById('ano-error-alert');
    if (err) err.classList.add('hidden');
    const backdrop = document.getElementById('ano-modal-backdrop');
    if (backdrop) {
        backdrop.classList.remove('hidden');
        backdrop.style.display = 'flex';
    }
}

function handleNovoAnoSubmit(e) {
    e.preventDefault();
    if (state.userRole === 'viewer') return;

    const input = document.getElementById('input-novo-ano');
    const ano = input ? input.value.trim() : '';
    if (!ano) return;

    if (state.anos.includes(ano)) {
        const err = document.getElementById('ano-error-alert');
        if (err) {
            err.classList.remove('hidden');
            err.style.display = 'flex';
        }
        return;
    }

    state.anos.push(ano);
    state.anos.sort();
    saveListsToStorage();
    state.currentAno = ano;
    populateDropdowns();

    const backdrop = document.getElementById('ano-modal-backdrop');
    if (backdrop) {
        backdrop.classList.add('hidden');
        backdrop.style.display = 'none';
    }
    updateMapStylesAndKPIs();
}

function openCulturaModal() {
    if (state.userRole === 'viewer') return;
    const input = document.getElementById('input-nova-cultura');
    if (input) input.value = '';
    const err = document.getElementById('cultura-error-alert');
    if (err) err.classList.add('hidden');
    const backdrop = document.getElementById('cultura-modal-backdrop');
    if (backdrop) {
        backdrop.classList.remove('hidden');
        backdrop.style.display = 'flex';
    }
}

function handleNovaCulturaSubmit(e) {
    e.preventDefault();
    if (state.userRole === 'viewer') return;

    const input = document.getElementById('input-nova-cultura');
    const cultura = input ? input.value.trim() : '';
    if (!cultura) return;

    const exists = state.culturas.some(c => c.toLowerCase() === cultura.toLowerCase());
    if (exists) {
        const err = document.getElementById('cultura-error-alert');
        if (err) {
            err.classList.remove('hidden');
            err.style.display = 'flex';
        }
        return;
    }

    state.culturas.push(cultura);
    saveListsToStorage();
    state.currentCultura = cultura;
    populateDropdowns();

    const backdrop = document.getElementById('cultura-modal-backdrop');
    if (backdrop) {
        backdrop.classList.add('hidden');
        backdrop.style.display = 'none';
    }
    updateMapStylesAndKPIs();
}

// ==========================================================================
// CONFIGURAÇÃO DOS EVENT LISTENERS
// ==========================================================================
function setupEventListeners() {
    document.addEventListener('keydown', event => {
        if(event.key==='Shift'){
            state.shiftPressed=true;
            if(state.userRole!=='viewer'&&!event.target?.closest?.('input,textarea,select,[contenteditable="true"]'))document.body.classList.add('map-multiselect-shift');
        }
    });
    document.addEventListener('keyup', event => {
        if(event.key==='Shift'){state.shiftPressed=false;document.body.classList.remove('map-multiselect-shift');}
    });
    window.addEventListener('blur',()=>{state.shiftPressed=false;document.body.classList.remove('map-multiselect-shift');});
    document.addEventListener('mousedown',event=>{
        if(state.userRole==='viewer'||!(event.shiftKey||state.shiftPressed)||!event.target?.closest?.('#map'))return;
        if(event.target.closest('input,textarea,select,button,a,[contenteditable="true"]'))return;
        event.preventDefault();window.getSelection?.()?.removeAllRanges();
    },true);
    document.getElementById('btn-edit-selected-talhoes')?.addEventListener('click', () => {
        if (state.userRole !== 'viewer' && state.selectedFeatures.size) AdubacaoModal.open(Array.from(state.selectedFeatures.values()));
    });
    document.getElementById('btn-clear-selected-talhoes')?.addEventListener('click', () => TalhaoSelection.clear());
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        if (AdubacaoModal.currentFeature) AdubacaoModal.close();
        else TalhaoSelection.clear();
    });
    const harvestFile = document.getElementById('harvest-file');
    if (harvestFile) harvestFile.addEventListener('change', async () => {
        const file = harvestFile.files[0];
        if (!file) return;
        const status = document.getElementById('harvest-import-status');
        harvestFile.disabled = true;
        try {
            if (status) status.textContent = 'Conferindo o GeoJSON…';
            if (file.size > 50 * 1024 * 1024) throw new Error('Arquivo maior que 50 MB. Use a versão de amostra preparada para o teste.');
            const data = HarvestImport.normalize(JSON.parse(await file.text()));
            state.harvestData = data;
            state.harvestSummary = null;
            if (state.currentTab === 'colheita') {
                state.currentFazenda = 'ALL';
                state.currentGleba = 'ALL';
                refreshMapFilters();
                document.getElementById('info-panel')?.classList.add('hidden');
                updateFilterTag();
                renderMap(true);
            }
            const farms = new Set(data.features.map(feature => feature.properties.Fazenda));
            if (status) status.textContent = `${file.name}: ${data.features.length} feições em ${farms.size} fazendas. Milho / 2026. Teste somente nesta sessão; não salvo no banco.`;
        } catch (error) {
            if (status) status.textContent = `Arquivo não importado: ${error.message}`;
        } finally {
            harvestFile.disabled = false;
            harvestFile.value = '';
        }
    });
    // 1. Filtro de Fazenda Principal
    const fazendaFilter = document.getElementById('fazenda-filter');
    if (fazendaFilter) {
        fazendaFilter.addEventListener('change', (e) => {
            state.currentFazenda = e.target.value;
            populateGlebaFilter(getActiveMapData());
            updateFilterTag();
            renderMap(true);
        });
    }

    const glebaFilter = document.getElementById('gleba-filter');
    if (glebaFilter) {
        glebaFilter.addEventListener('change', (e) => {
            state.currentGleba = e.target.value;
            state.currentFazenda = 'ALL';
            populateFazendaFilter(getActiveMapData());
            updateFilterTag();
            renderMap(true);
        });
    }

    // 2. Filtros Operacionais do Calcário
    const filterAno = document.getElementById('filter-ano');
    if (filterAno) {
        filterAno.addEventListener('change', (e) => {
            state.currentAno = e.target.value;
            updateFilterTag();
            updateMapStylesAndKPIs();
        });
    }

    const filterCultura = document.getElementById('filter-cultura');
    if (filterCultura) {
        filterCultura.addEventListener('change', (e) => {
            state.currentCultura = e.target.value;
            SharedSeedCatalog.mergeNames([...(window.SeedCycleCatalog?.names || []), ...SharedSeedCatalog.collectLocalNames()]);
            updateFilterTag();
            updateMapStylesAndKPIs();
        });
    }

    const filterProduto = document.getElementById('filter-produto');
    if (filterProduto) {
        filterProduto.addEventListener('change', (e) => {
            state.currentProduto = e.target.value;
            updateFilterTag();
            updateMapStylesAndKPIs();
        });
    }

    // 3. Controle de Permissões (Editor / Visualizador)
    const btnEditor = document.getElementById('role-editor-btn');
    if (btnEditor) {
        btnEditor.addEventListener('click', () => {
            if (window.portalAccessRole !== 'admin') return;
            state.userRole = 'editor';
            saveListsToStorage();
            updateRoleUI();
        });
    }

    const btnViewer = document.getElementById('role-viewer-btn');
    if (btnViewer) {
        btnViewer.addEventListener('click', () => {
            if (window.portalAccessRole !== 'admin') return;
            state.userRole = 'viewer';
            saveListsToStorage();
            updateRoleUI();
        });
    }

    // 4. Navegação Lateral
    const adubacaoGroup = document.getElementById('nav-adubacao-group');
    const subtabCalcario = document.getElementById('subtab-calcario-btn');
    const plantioGroup = document.getElementById('nav-plantio-group');
    const subtabPlantio = document.getElementById('subtab-mapa-plantio-btn');
    const sprayingGroup = document.getElementById('nav-pulverizacao-group');

    function switchMainTab(tabKey, subtabKey = null) {
        if (!tabKey || tabKey === 'linhas') return;
        if (tabKey === 'pulverizacao' && !canAccessSprayDesignerMap() && subtabKey !== 'resumo-aplicacao') {
            subtabKey = 'resumo-aplicacao';
        }

        if (state.currentTab === 'adubacao' && state.currentProduto !== 'Plantio') {
            state.lastAdubacaoProduto = state.currentProduto;
        }
        const previousTab = state.currentTab;
        state.currentTab = tabKey;
        state.plantingEligibilityMode = false;
        if (tabKey === 'plantio') state.operationalMode = 'aplicacao';
        sprayingGroup?.classList.toggle('expanded',tabKey==='pulverizacao');
        if (tabKey === 'colheita' && previousTab !== 'colheita') {
            state.currentFazenda = 'ALL';
            state.currentGleba = 'ALL';
        }
        refreshMapFilters();

        if (tabKey === 'plantio') {
            state.currentProduto = 'Plantio';
        } else if (tabKey === 'adubacao') {
            state.currentProduto = state.lastAdubacaoProduto || state.produtos[0];
            const productSelect = document.getElementById('filter-produto');
            if (productSelect) productSelect.value = state.currentProduto;
        }

        const infoPanel = document.getElementById('info-panel');
        const calcarioFilterBar = document.getElementById('calcario-filter-bar');
        const calcarioDashboard = document.getElementById('calcario-dashboard');
        const planningBanner = document.getElementById('planning-banner-bar');
        const genericOpBar = document.getElementById('generic-op-bar');

        if (tabKey === 'adubacao') {
            state.currentSubTab = subtabKey || 'calcario';
            if (subtabCalcario) subtabCalcario.classList.toggle('active', state.currentSubTab === 'calcario');
            if (subtabPlantio) subtabPlantio.classList.remove('active');
            if (adubacaoGroup) adubacaoGroup.classList.add('expanded');
            if (plantioGroup) plantioGroup.classList.remove('expanded');
            if (infoPanel) infoPanel.classList.add('hidden');
        } else if (tabKey === 'plantio') {
            state.currentSubTab = subtabKey || 'mapa-plantio';
            if (subtabCalcario) subtabCalcario.classList.remove('active');
            if (subtabPlantio) subtabPlantio.classList.add('active');
            if (adubacaoGroup) adubacaoGroup.classList.remove('expanded');
            if (plantioGroup) plantioGroup.classList.add('expanded');
            if (infoPanel) infoPanel.classList.add('hidden');
        } else {
            state.currentSubTab = tabKey==='pulverizacao' ? subtabKey || 'tabela-pulverizacao' : null;
            if (subtabCalcario) subtabCalcario.classList.remove('active');
            if (subtabPlantio) subtabPlantio.classList.remove('active');
            if (adubacaoGroup) adubacaoGroup.classList.remove('expanded');
            if (plantioGroup) plantioGroup.classList.remove('expanded');
            if (calcarioFilterBar) calcarioFilterBar.classList.add('hidden');
            if (calcarioDashboard) calcarioDashboard.classList.add('hidden');
            if (planningBanner) planningBanner.classList.add('hidden');
            if (infoPanel) infoPanel.classList.add('hidden');

            try {
                if (typeof AdubacaoModal !== 'undefined' && AdubacaoModal.close) {
                    AdubacaoModal.close();
                }
            } catch (e) {
                console.warn('Erro ao fechar modal de adubacao:', e);
            }
        }

        // Atualiza imediatamente o estado visual dos botões da sidebar
        document.querySelectorAll('#sub-nav-adubacao [data-subtab]').forEach(button => {
            button.classList.toggle('active', tabKey === 'adubacao' && button.dataset.subtab === state.currentSubTab);
        });
        document.querySelectorAll('#sub-nav-plantio [data-subtab]').forEach(button => {
            button.classList.toggle('active', tabKey === 'plantio' && button.dataset.subtab === state.currentSubTab);
        });
        document.querySelectorAll('.sidebar-nav .tab-btn').forEach(btn => {
            const isCurrent = (btn.dataset.tab === tabKey);
            btn.classList.toggle('active', isCurrent);
        });

        updateOperationUI();
        updateFilterTag();
        window.dispatchEvent(new CustomEvent('geoportal:operation-change'));

        try {
            renderMap(true);
        } catch (e) {
            console.error('Erro ao renderizar mapa ao trocar de aba:', e);
        }
    }

    document.querySelectorAll('.sidebar-nav .tab-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const currentBtn = e.target.closest('.tab-btn');
            const tabKey = currentBtn ? currentBtn.dataset.tab : null;
            if (!tabKey) return;

            if (tabKey === 'adubacao') {
                if (state.currentTab === 'adubacao') {
                    if (adubacaoGroup) adubacaoGroup.classList.toggle('expanded');
                } else {
                    switchMainTab('adubacao', 'calcario');
                }
            } else if (tabKey === 'plantio') {
                if (state.currentTab === 'plantio') {
                    if (plantioGroup) plantioGroup.classList.toggle('expanded');
                } else {
                    switchMainTab('plantio', 'mapa-plantio');
                }
            } else if(tabKey==='pulverizacao'){
                if(state.currentTab==='pulverizacao')sprayingGroup?.classList.toggle('expanded');
                else switchMainTab('pulverizacao','tabela-pulverizacao');
            } else {
                switchMainTab(tabKey);
            }
        });
    });

    // Subitem Atualizar Mapa de Calcário
    document.getElementById('subtab-logistica-btn')?.addEventListener('click', event => {
        event.stopPropagation();
        AdubacaoModal.close();
        switchMainTab('adubacao', 'logistica');
    });
    if (subtabCalcario) {
        subtabCalcario.addEventListener('click', (e) => {
            e.stopPropagation();
            switchMainTab('adubacao', 'calcario');
        });
    }

    document.querySelectorAll('#sub-nav-plantio [data-subtab]').forEach(button => {
        button.addEventListener('click', (e) => {
            e.stopPropagation();
            switchMainTab('plantio', button.dataset.subtab);
        });
    });
    document.querySelectorAll('[data-spray-view]').forEach(button=>button.addEventListener('click',event=>{event.stopPropagation();switchMainTab('pulverizacao',button.dataset.sprayView);}));
    window.addEventListener('geoportal:spray-view',event=>{
        if(['tabela-pulverizacao','mapa-pulverizacao','resumo-aplicacao'].includes(event.detail?.view))switchMainTab('pulverizacao',event.detail.view);
    });

    // Alternância de Modos (Aplicação vs Planejamento)
    const btnModeAplicacao = document.getElementById('btn-mode-aplicacao');
    const btnModePlanejamento = document.getElementById('btn-mode-planejamento');

    if (btnModeAplicacao) {
        btnModeAplicacao.addEventListener('click', () => {
            state.operationalMode = 'aplicacao';
            btnModeAplicacao.classList.add('active');
            if (btnModePlanejamento) btnModePlanejamento.classList.remove('active');
            updateMapStylesAndKPIs();
            updatePlanningBannerUI();
        });
    }

    if (btnModePlanejamento) {
        btnModePlanejamento.addEventListener('click', () => {
            if (state.currentTab === 'plantio') return;
            state.operationalMode = 'planejamento';
            TalhaoSelection.clear();
            btnModePlanejamento.classList.add('active');
            if (btnModeAplicacao) btnModeAplicacao.classList.remove('active');
            updateMapStylesAndKPIs();
            updatePlanningBannerUI();
        });
    }

    const btnPlanSelectAll = document.getElementById('btn-plan-select-all');
    if (btnPlanSelectAll) {
        btnPlanSelectAll.addEventListener('click', () => {
            PlanningManager.selectAll(state.currentFazenda, state.currentAno, state.currentCultura, state.currentProduto);
            updateMapStylesAndKPIs();
            updatePlanningBannerUI();
        });
    }

    const btnPlanClearAll = document.getElementById('btn-plan-clear-all');
    if (btnPlanClearAll) {
        btnPlanClearAll.addEventListener('click', () => {
            PlanningManager.clearAll(state.currentFazenda, state.currentAno, state.currentCultura, state.currentProduto);
            updateMapStylesAndKPIs();
            updatePlanningBannerUI();
        });
    }

    // 5. Botões de Adicionar Novos Insumos / Filtros
    const btnAddProd = document.getElementById('btn-add-produto');
    if (btnAddProd) btnAddProd.addEventListener('click', openProdutoModal);
    const btnCloseProd = document.getElementById('btn-close-produto-modal');
    if (btnCloseProd) btnCloseProd.addEventListener('click', () => {
        const b = document.getElementById('produto-modal-backdrop');
        if (b) { b.classList.add('hidden'); b.style.display = 'none'; }
    });
    const btnCancProd = document.getElementById('btn-cancelar-produto');
    if (btnCancProd) btnCancProd.addEventListener('click', () => {
        const b = document.getElementById('produto-modal-backdrop');
        if (b) { b.classList.add('hidden'); b.style.display = 'none'; }
    });
    const formProd = document.getElementById('form-novo-produto');
    if (formProd) formProd.addEventListener('submit', handleNovoProdutoSubmit);

    const btnAddAno = document.getElementById('btn-add-ano');
    if (btnAddAno) btnAddAno.addEventListener('click', openAnoModal);
    const btnCloseAno = document.getElementById('btn-close-ano-modal');
    if (btnCloseAno) btnCloseAno.addEventListener('click', () => {
        const b = document.getElementById('ano-modal-backdrop');
        if (b) { b.classList.add('hidden'); b.style.display = 'none'; }
    });
    const btnCancAno = document.getElementById('btn-cancelar-ano');
    if (btnCancAno) btnCancAno.addEventListener('click', () => {
        const b = document.getElementById('ano-modal-backdrop');
        if (b) { b.classList.add('hidden'); b.style.display = 'none'; }
    });
    const formAno = document.getElementById('form-novo-ano');
    if (formAno) formAno.addEventListener('submit', handleNovoAnoSubmit);

    const btnAddCult = document.getElementById('btn-add-cultura');
    if (btnAddCult) btnAddCult.addEventListener('click', openCulturaModal);
    const btnCloseCult = document.getElementById('btn-close-cultura-modal');
    if (btnCloseCult) btnCloseCult.addEventListener('click', () => {
        const b = document.getElementById('cultura-modal-backdrop');
        if (b) { b.classList.add('hidden'); b.style.display = 'none'; }
    });
    const btnCancCult = document.getElementById('btn-cancelar-cultura');
    if (btnCancCult) btnCancCult.addEventListener('click', () => {
        const b = document.getElementById('cultura-modal-backdrop');
        if (b) { b.classList.add('hidden'); b.style.display = 'none'; }
    });
    const formCult = document.getElementById('form-nova-cultura');
    if (formCult) formCult.addEventListener('submit', handleNovaCulturaSubmit);

    // 6. Toggle de Minimização do Dashboard no Topo do Mapa
    const btnToggleDash = document.getElementById('btn-toggle-dash');
    if (btnToggleDash) {
        btnToggleDash.addEventListener('click', () => {
            const dash = document.getElementById('calcario-dashboard');
            if (!dash) return;
            const collapsed = dash.classList.toggle('collapsed');
            const label = collapsed ? 'Expandir indicadores' : 'Recolher indicadores';
            btnToggleDash.setAttribute('aria-expanded', String(!collapsed));
            btnToggleDash.setAttribute('aria-label', label);
            btnToggleDash.title = label;
        });
    }

    // 8. Botão Fechar Painel Informativo Fixo
    const btnCloseInfo = document.getElementById('btn-close-info');
    if (btnCloseInfo) {
        btnCloseInfo.addEventListener('click', () => {
            const infoPanel = document.getElementById('info-panel');
            if (infoPanel) infoPanel.classList.add('hidden');
        });
    }

    // 9. Mapa Base (Satélite vs Fundo Branco)
    document.querySelectorAll('input[name="basemap"]').forEach(radio => {
        radio.addEventListener('change', (e) => {
            const selected = e.target.value;
            Object.values(state.basemapLayers).forEach(layer => {
                if (state.map.hasLayer(layer)) {
                    state.map.removeLayer(layer);
                }
            });
            state.basemapLayers[selected].addTo(state.map);
        });
    });
}

