import { relationPresentation, type RelationMetadata } from '../../../supabase/functions/cross-data-analyzer/relation-contract';
import { frenchMedicalLabel } from '../../../supabase/functions/_shared/medical-terminology';
import { reconcileArchivedDirection, groupRiskPairs, clinicalDangerLabel, needsVaricellaWarning, canDisplayRiskScore, clinicalSourceUrls, interactionEffectLabel } from './crossDataDisplay';
import type { PairAssessment } from '../../../supabase/functions/cross-data-analyzer/analysis-utils';
import { buildPairHash, ensureAnalysisShape } from '../../../supabase/functions/cross-data-analyzer/analysis-utils';
import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Virtuoso } from 'react-virtuoso';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { supabase } from '@/integrations/supabase/client';
import { useAutoTranslation } from '@/contexts/TranslationContext';
import {
  Brain,
  Loader2,
  AlertTriangle,
  ArrowRight,
  Link2,
  Activity,
  Pill,
  Stethoscope,
  CheckCircle2,
  XCircle,
  HelpCircle,
  Globe,
  ExternalLink,
  BookOpen,
  Search,
  X,
  CheckSquare,
  Square,
  Tablets,
  Network,
  LayoutGrid,
  ChevronDown,
  ChevronUp,
  Database,
} from 'lucide-react';
import { toast } from 'sonner';
import { useCrossMatrix } from '@/hooks/useCrossMatrix';
import { useAI } from '@/contexts/AIContext';
import { resolveAIJob, type AIJobProgress } from '@/lib/aiJobs';
import { VideoLoader } from './VideoLoader';
import { RelationshipMatrix } from './RelationshipMatrix';
import { RiskNetworkGraph } from './RiskNetworkGraph';
import { reconcileGraphSelectionRequest, snapshotExternalEntities, snapshotSelectionIds,
  type GraphEntity } from './crossGraphGroups';
import { AgentCrossAnalysisPanel, type AgentReview } from './AgentCrossAnalysisPanel';
import useMedicalStats from '@/hooks/useMedicalStats';
import {
  getAppropriatenessBadgeLabel,
  isAppropriatenessSuccess,
  isAppropriatenessWarning,
  supportsAppropriatenessBadge,
} from './crossDataDisplay';

interface Pathology {
  id: string;
  name: string;
  category: string | null;
  specialty: string | null;
  severity: string | null;
  isExternal?: boolean;
}

interface Symptom {
  id: string;
  name: string;
  body_system: string | null;
  isExternal?: boolean;
}

interface Treatment {
  id: string;
  name: string;
  pathology_id: string;
  type: string | null;
  isExternal?: boolean;
}

interface Medication {
  id: string;
  name: string;
  atc_code: string | null;
  substance: string | null;
  isExternal?: boolean;
}

interface WebSource {
  title: string;
  url: string;
}

interface WebResearch {
  query: string;
  pairHash?: string;
  status?: 'matched' | 'empty' | 'unavailable';
  retrievedAt?: string;
  findings: string[];
  sources: WebSource[];
}

interface CausalLink extends RelationMetadata {
  from: string;
  fromType: 'symptom' | 'pathology' | 'treatment' | 'medication';
  to: string;
  toType: 'symptom' | 'pathology' | 'treatment' | 'medication';
  relationship: string;
  probability: 'high' | 'medium' | 'low';
  evidence: string;
  patientCount: number;
  webSources?: string[];
  isAppropriate?: boolean; // Pour les traitements: indique si adapté à la pathologie
  effectType?: 'therapeutic' | 'adverse' | 'both'; // Type d'effet: thérapeutique, indésirable ou les deux
  therapeuticDetails?: string; // Détails de l'effet thérapeutique
  adverseDetails?: string; // Détails de l'effet indésirable
  dangerLevel?: 'critical' | 'high' | 'moderate' | 'low';
  interactionType?: 'drug-drug' | 'drug-treatment' | 'pathology-danger';
  symptomFrequency?: 'principal' | 'frequent' | 'possible' | 'rare';
}

interface Alternative {
  for: string;
  forType: string;
  reason: string;
  suggestions: string[];
  evidence?: string;
}

interface ProposedChange {
  action: 'replace' | 'remove' | 'add';
  target: string;
  targetType: 'medication' | 'treatment';
  reason: string;
  replacement?: string;
  replacementType?: 'medication' | 'treatment';
  improvementScore: number;
}

interface SchemaStats {
  redLinks: number;
  orangeLinks: number;
  greenLinks: number;
  totalDangerScore: number;
  inappropriateCount: number;
  adverseEffectCount: number;
}

interface SchemaComparison {
  currentScore: number | null;
  proposedScore: number | null;
  improvementPercent: number | null;
  currentStats: SchemaStats;
  proposedStats: SchemaStats;
  proposedChanges: ProposedChange[];
  benefitRiskRatio: { current: number | null; proposed: number | null };
  clinicalSummary: string;
}

interface TreatmentSchemaStep {
  action: 'keep' | 'replace' | 'remove' | 'add' | 'monitor';
  target: string;
  targetType: 'medication' | 'treatment' | 'monitoring';
  replacement?: string;
  rationale: string;
  monitoring?: string[];
  riskMitigation?: string[];
}

interface TreatmentSchema {
  title: string;
  priority: 'preferred' | 'alternative' | 'cautious';
  rationale: string;
  expectedBenefits: string[];
  residualRisks: string[];
  steps: TreatmentSchemaStep[];
  monitoringPlan: string[];
  patientWarnings: string[];
  confidence: 'high' | 'medium' | 'low';
}

interface AnalysisResult {
  agentReview?: AgentReview;
  engineVersion?: number;
  requiresReanalysis?: boolean;
  causalLinks: CausalLink[];
  summary: string;
  warnings: string[];
  recommendations: string[];
  webResearch?: WebResearch[];
  pairAssessments?: PairAssessment[];
  alternatives?: Alternative[];
  schemaComparison?: SchemaComparison;
  treatmentSchemas?: TreatmentSchema[];
}

interface PatientData {
  id: string;
  linked_pathologies?: { pathologies?: { id: string; name: string } }[];
  linked_medications?: { medications?: { id: string; name: string } }[];
  linked_symptoms?: { symptoms?: { id: string; name: string } }[];
  linked_treatments?: { treatments?: { id: string; name: string } }[];
  pathologies?: { name: string };
  medical_notes_nlp?: string;
  treatment?: string;
}

interface CrossDataAnalyzerProps {
  patientData?: PatientData;
}

interface NCBIConcept {
  id: string;
  name: string;
  description?: string;
}

const CrossDataAnalyzer = ({ patientData }: CrossDataAnalyzerProps) => {
  const { invokeAI } = useAI();
  const matrix = useCrossMatrix<AnalysisResult>(patientData?.id, true);
  const scopeKey = patientData?.id ?? 'general';
  const graphScope = useRef(scopeKey);
  const retiredScopeJob = useRef<string | null>(null);
  if (graphScope.current !== scopeKey) {
    retiredScopeJob.current = matrix.job?.id ?? null;
    graphScope.current = scopeKey;
  }
  // A job from the previous patient is never displayed while the hook reloads.
  const displayedJob = matrix.job?.id === retiredScopeJob.current ? null : matrix.job;
  const invokeCrossCloud = (name: string, body: unknown) => supabase.functions.invoke(name, { body });
  const matrixActive = displayedJob && !displayedJob.stalled && ['processing', 'queued'].includes(displayedJob.status);
  const matrixResume = displayedJob && (displayedJob.stalled || displayedJob.status === 'failed');
  const [pathologies, setPathologies] = useState<Pathology[]>([]);
  const [symptoms, setSymptoms] = useState<Symptom[]>([]);
  const [treatments, setTreatments] = useState<Treatment[]>([]);
  const [medications, setMedications] = useState<Medication[]>([]);
  const [loading, setLoading] = useState(true);
  const [showLoader, setShowLoader] = useState(true);
  const [fadeOut, setFadeOut] = useState(false);
  const [generatingTreatmentSchemas, setGeneratingTreatmentSchemas] = useState(false);
  const [analysisProgress, setAnalysisProgress] = useState<AIJobProgress | null>(null);
  const [isAutoSelecting, setIsAutoSelecting] = useState(false);
  const [storedResult, setResult] = useState<AnalysisResult | null>(null);
  const resultJob = useRef<string | null>(null);
  const displayedElements = Array.isArray(displayedJob?.result_payload?.elements) ? displayedJob.result_payload.elements : [];
  const rawResult = displayedJob && resultJob.current === displayedJob.id ? storedResult : displayedJob?.result_payload?.analysis ?? null;
  const result = useMemo(() => {
    if (!rawResult) return null;
    const links = rawResult.causalLinks ?? [];
    const corrected = links.map(reconcileArchivedDirection);
    const revised = new Set(corrected.filter((link, i) => link !== links[i]).map(link =>
      buildPairHash(link.from, link.fromType, link.to, link.toType)));
    if (!revised.size) return rawResult;
    return { ...rawResult, causalLinks: corrected,
      pairAssessments: rawResult.pairAssessments?.map(item => revised.has(item.pairHash)
        ? { ...item, directions: undefined, headline: 'Contexte infectieux à vérifier',
            explanation: 'Les liens affichés distinguent la susceptibilité infectieuse des observations de rechute concomitante.' }
        : item) };
  }, [rawResult]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    resultJob.current = displayedJob?.id ?? null;
    setResult(displayedJob?.result_payload?.analysis ?? null);
  }, [displayedJob]);
  const [viewMode, setViewMode] = useState<'list' | 'network'>('list');

  const [selectionScope, setSelectionScope] = useState(scopeKey);
  const [storedPathologies, setSelectedPathologies] = useState<string[]>([]);
  const [storedSymptoms, setSelectedSymptoms] = useState<string[]>([]);
  const [storedTreatments, setSelectedTreatments] = useState<string[]>([]);
  const [storedMedications, setSelectedMedications] = useState<string[]>([]);
  const selectedPathologies = selectionScope === scopeKey ? storedPathologies : [];
  const selectedSymptoms = selectionScope === scopeKey ? storedSymptoms : [];
  const selectedTreatments = selectionScope === scopeKey ? storedTreatments : [];
  const selectedMedications = selectionScope === scopeKey ? storedMedications : [];
  const restoredSelectionJob = useRef<string | null>(null);
  const [graphMatchesSnapshot, setGraphMatchesSnapshot] = useState(true);
  useEffect(() => {
    restoredSelectionJob.current = null;
    setSelectionScope(scopeKey);
    setSelectedPathologies([]); setSelectedSymptoms([]); setSelectedTreatments([]); setSelectedMedications([]);
    setGraphMatchesSnapshot(true);
  }, [scopeKey]);
  useEffect(() => {
    if (!displayedJob || loading || restoredSelectionJob.current === displayedJob.id) return;
    restoredSelectionJob.current = displayedJob.id;
    const selection = snapshotSelectionIds(displayedJob.selection);
    const external = snapshotExternalEntities(displayedJob.selection);
    setSelectedPathologies(selection.pathologyIds); setSelectedSymptoms(selection.symptomIds);
    setSelectedTreatments(selection.treatmentIds); setSelectedMedications(selection.medicationIds);
    // Catalogue loading has finished. Restore external concepts once, without
    // replacing the user's draft on the next progress poll.
    setPathologies(previous => [...new Map([...previous, ...external.filter(e => e.type === 'pathology')
      .map(e => ({ ...e, category: 'NCBI', specialty: null, severity: null, isExternal: true }))].map(e => [e.id, e])).values()]);
    setSymptoms(previous => [...new Map([...previous, ...external.filter(e => e.type === 'symptom')
      .map(e => ({ ...e, body_system: 'NCBI', isExternal: true }))].map(e => [e.id, e])).values()]);
    setTreatments(previous => [...new Map([...previous, ...external.filter(e => e.type === 'treatment')
      .map(e => ({ ...e, pathology_id: '', type: null, isExternal: true }))].map(e => [e.id, e])).values()]);
    setMedications(previous => [...new Map([...previous, ...external.filter(e => e.type === 'medication')
      .map(e => ({ ...e, atc_code: null, substance: null, isExternal: true }))].map(e => [e.id, e])).values()]);
    setGraphMatchesSnapshot(true);
  }, [displayedJob, loading]);

  // Filtres de recherche texte
  const [searchPathologies, setSearchPathologies] = useState('');
  const [searchSymptoms, setSearchSymptoms] = useState('');
  const [searchTreatments, setSearchTreatments] = useState('');
  const [searchMedications, setSearchMedications] = useState('');

  // Filtres avancés
  const [filterPathologyCategory, setFilterPathologyCategory] = useState<string>('all');
  const [filterPathologySpecialty, setFilterPathologySpecialty] = useState<string>('all');
  const [filterPathologySeverity, setFilterPathologySeverity] = useState<string>('all');
  const [filterSymptomBodySystem, setFilterSymptomBodySystem] = useState<string>('all');
  const [filterTreatmentType, setFilterTreatmentType] = useState<string>('all');
  const [filterMedicationAtc, setFilterMedicationAtc] = useState<string>('all');

  // Hook de traduction automatique
  const { t } = useAutoTranslation();

  // NEW: Statistiques médicales globales (21M+)
  const { stats: medicalStats } = useMedicalStats();

  // Debounce search terms
  const [debouncedSearchPathologies, setDebouncedSearchPathologies] = useState(searchPathologies);
  const [debouncedSearchSymptoms, setDebouncedSearchSymptoms] = useState(searchSymptoms);
  const [debouncedSearchTreatments, setDebouncedSearchTreatments] = useState(searchTreatments);
  const [debouncedSearchMedications, setDebouncedSearchMedications] = useState(searchMedications);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearchPathologies(searchPathologies), 300);
    return () => clearTimeout(timer);
  }, [searchPathologies]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearchSymptoms(searchSymptoms), 300);
    return () => clearTimeout(timer);
  }, [searchSymptoms]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearchTreatments(searchTreatments), 300);
    return () => clearTimeout(timer);
  }, [searchTreatments]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearchMedications(searchMedications), 300);
    return () => clearTimeout(timer);
  }, [searchMedications]);

  // Recherche externe NCBI
  const [isSearchingWeb, setIsSearchingWeb] = useState(false);

  const searchExternalConcepts = useCallback(async (query: string, type: 'pathology' | 'medication' | 'symptom', isAuto = false) => {
    if (!query || query.length < 3) {
      if (!isAuto) toast.error("Veuillez saisir au moins 3 caractères pour la recherche en ligne");
      return;
    }

    // Avoid searching if we already have the exact match to prevent spam
    if (type === 'pathology' && pathologies.some(p => p.name.toLowerCase() === query.toLowerCase())) return;
    if (type === 'symptom' && symptoms.some(s => s.name.toLowerCase() === query.toLowerCase())) return;
    if (type === 'medication' && medications.some(m => m.name.toLowerCase() === query.toLowerCase())) return;

    setIsSearchingWeb(true);
    try {
      const { data, error } = await invokeAI('search-medical-concepts', {
        query, type
      });

      if (error) throw error;

      if (data?.concepts) {
        let addedCount = 0;

        if (type === 'pathology') {
          const newItems: Pathology[] = data.concepts
            .filter((c: NCBIConcept) => !pathologies.some(p => p.id === c.id || p.name.toLowerCase() === c.name.toLowerCase()))
            .map((c: NCBIConcept) => ({
              id: c.id,
              name: c.name,
              category: 'NCBI',
              specialty: 'Importé',
              severity: 'unknown',
              isExternal: true
            }));
          if (newItems.length > 0) {
            setPathologies(prev => [...prev, ...newItems]);
            addedCount = newItems.length;
          }
        }
        else if (type === 'medication') {
          const newItems: Medication[] = data.concepts
            .filter((c: NCBIConcept) => !medications.some(m => m.id === c.id || m.name.toLowerCase() === c.name.toLowerCase()))
            .map((c: NCBIConcept) => ({
              id: c.id,
              name: c.name,
              atc_code: null,
              substance: c.description || null,
              isExternal: true
            }));
          if (newItems.length > 0) {
            setMedications(prev => [...prev, ...newItems]);
            addedCount = newItems.length;
          }
        }
        else if (type === 'symptom') {
          const newItems: Symptom[] = data.concepts
            .filter((c: NCBIConcept) => !symptoms.some(s => s.id === c.id || s.name.toLowerCase() === c.name.toLowerCase()))
            .map((c: NCBIConcept) => ({
              id: c.id,
              name: c.name,
              body_system: 'NCBI',
              isExternal: true
            }));
          if (newItems.length > 0) {
            setSymptoms(prev => [...prev, ...newItems]);
            addedCount = newItems.length;
          }
        }

        if (addedCount > 0 && !isAuto) {
          toast.success(`${addedCount} éléments ajoutés depuis NCBI`);
        } else if (!isAuto) {
          toast.info("Aucun nouvel élément trouvé sur NCBI");
        }
      }
    } catch (err) {
      console.error('Erreur recherche NCBI:', err);
      if (!isAuto) toast.error("Erreur lors de la recherche NCBI");
    } finally {
      setIsSearchingWeb(false);
    }
  }, [pathologies, symptoms, medications]);

  // Triggers automatiques pour la recherche externe (Smart Autocomplete)
  useEffect(() => {
    if (debouncedSearchPathologies.length >= 3) {
      searchExternalConcepts(debouncedSearchPathologies, 'pathology', true);
    }
  }, [debouncedSearchPathologies, searchExternalConcepts]);

  useEffect(() => {
    if (debouncedSearchSymptoms.length >= 3) {
      searchExternalConcepts(debouncedSearchSymptoms, 'symptom', true);
    }
  }, [debouncedSearchSymptoms, searchExternalConcepts]);

  useEffect(() => {
    if (debouncedSearchMedications.length >= 3) {
      searchExternalConcepts(debouncedSearchMedications, 'medication', true);
    }
  }, [debouncedSearchMedications, searchExternalConcepts]);

  // Options de filtres extraites des données
  const pathologyCategories = useMemo(() => {
    const cats = new Set<string>();
    pathologies.forEach(p => p.category && cats.add(p.category));
    return Array.from(cats).sort();
  }, [pathologies]);

  const pathologySpecialties = useMemo(() => {
    const specs = new Set<string>();
    pathologies.forEach(p => p.specialty && specs.add(p.specialty));
    return Array.from(specs).sort();
  }, [pathologies]);

  const pathologySeverities = useMemo(() => {
    const sevs = new Set<string>();
    pathologies.forEach(p => p.severity && sevs.add(p.severity));
    return Array.from(sevs).sort();
  }, [pathologies]);

  const symptomBodySystems = useMemo(() => {
    const systems = new Set<string>();
    symptoms.forEach(s => s.body_system && systems.add(s.body_system));
    return Array.from(systems).sort();
  }, [symptoms]);

  const treatmentTypes = useMemo(() => {
    const types = new Set<string>();
    treatments.forEach(t => t.type && types.add(t.type));
    return Array.from(types).sort();
  }, [treatments]);

  const medicationAtcCodes = useMemo(() => {
    const codes = new Set<string>();
    medications.forEach(m => {
      if (m.atc_code) {
        // Extraire la première lettre du code ATC pour le groupe principal
        codes.add(m.atc_code.substring(0, 1));
      }
    });
    return Array.from(codes).sort();
  }, [medications]);

  // Filtrage des données
  const filteredPathologies = useMemo(() => {
    return pathologies.filter(p => {
      const matchesSearch = !debouncedSearchPathologies.trim() ||
        p.name.toLowerCase().includes(debouncedSearchPathologies.toLowerCase());
      const matchesCategory = filterPathologyCategory === 'all' ||
        p.category === filterPathologyCategory;
      const matchesSpecialty = filterPathologySpecialty === 'all' ||
        p.specialty === filterPathologySpecialty;
      const matchesSeverity = filterPathologySeverity === 'all' ||
        p.severity === filterPathologySeverity;
      return matchesSearch && matchesCategory && matchesSpecialty && matchesSeverity;
    });
  }, [pathologies, debouncedSearchPathologies, filterPathologyCategory, filterPathologySpecialty, filterPathologySeverity]);

  const filteredSymptoms = useMemo(() => {
    return symptoms.filter(s => {
      const matchesSearch = !debouncedSearchSymptoms.trim() ||
        s.name.toLowerCase().includes(debouncedSearchSymptoms.toLowerCase());
      const matchesBodySystem = filterSymptomBodySystem === 'all' ||
        s.body_system === filterSymptomBodySystem;
      return matchesSearch && matchesBodySystem;
    });
  }, [symptoms, debouncedSearchSymptoms, filterSymptomBodySystem]);

  const filteredTreatments = useMemo(() => {
    return treatments.filter(t => {
      const matchesSearch = !debouncedSearchTreatments.trim() ||
        t.name.toLowerCase().includes(debouncedSearchTreatments.toLowerCase());
      const matchesType = filterTreatmentType === 'all' ||
        t.type === filterTreatmentType;
      return matchesSearch && matchesType;
    });
  }, [treatments, debouncedSearchTreatments, filterTreatmentType]);

  const filteredMedications = useMemo(() => {
    return medications.filter(m => {
      const matchesSearch = !debouncedSearchMedications.trim() ||
        m.name.toLowerCase().includes(debouncedSearchMedications.toLowerCase()) ||
        (m.substance && m.substance.toLowerCase().includes(debouncedSearchMedications.toLowerCase()));
      const matchesAtc = filterMedicationAtc === 'all' ||
        (m.atc_code && m.atc_code.startsWith(filterMedicationAtc));
      return matchesSearch && matchesAtc;
    });
  }, [medications, debouncedSearchMedications, filterMedicationAtc]);

  useEffect(() => {
    const fetchAllRows = async <T,>(
      table: 'pathologies' | 'symptoms' | 'treatments' | 'medications',
      selectQuery: string
    ): Promise<T[]> => {
      const pageSize = 1000;
      let allData: T[] = [];
      let from = 0;
      let hasMore = true;

      while (hasMore) {
        const { data, error } = await supabase
          .from(table)
          .select(selectQuery)
          .order('name', { ascending: true })
          .order('id', { ascending: true }) // Tri stable pour éviter les doublons de pagination
          .range(from, from + pageSize - 1);

        if (error) {
          console.error(`Erreur chargement ${table}:`, error);
          break;
        }

        if (data) {
          allData = [...allData, ...data as unknown as T[]];
          hasMore = data.length === pageSize;
          from += pageSize;
        } else {
          hasMore = false;
        }
      }

      // Déduplication de sécurité sur l'ID
      return Array.from(new Map(allData.map((item: T & { id: string }) => [item.id, item])).values());
    };

    const fetchData = async () => {
      setLoading(true);

      const [pathologiesData, symptomsData, treatmentsData, medicationsData] = await Promise.all([
        fetchAllRows<Pathology>('pathologies', 'id, name, category, specialty, severity'),
        fetchAllRows<Symptom>('symptoms', 'id, name, body_system'),
        fetchAllRows<Treatment>('treatments', 'id, name, pathology_id, type'),
        fetchAllRows<Medication>('medications', 'id, name, atc_code, substance')
      ]);

      setPathologies(pathologiesData);
      setSymptoms(symptomsData);
      setTreatments(treatmentsData);
      setMedications(medicationsData);
      setLoading(false);

      setMedications(medicationsData);
      setLoading(false);

      // Les stats réelles sont gérées par useMedicalStats
    };

    fetchData();
  }, []);

  // Pré-sélection automatique des données patient
  useEffect(() => {
    if (!patientData || displayedJob || loading || pathologies.length === 0) return;

    const autoSelectPatientData = async () => {
      setIsAutoSelecting(true);
      setShowLoader(true);
      setFadeOut(false);

      try {
        const selectedPathIds: string[] = [];
        const selectedTreatIds: string[] = [];
        const selectedMedIds: string[] = [];
        const selectedSymptIds: string[] = [];

        // Fonction de nuance pour comparer les termes FR/EN
        const matchesWithNuance = (dbName: string, searchTerm: string): boolean => {
          const normalize = (str: string) => str.toLowerCase().trim()
            .replace(/[àáâãäå]/g, 'a')
            .replace(/[èéêë]/g, 'e')
            .replace(/[ìíîï]/g, 'i')
            .replace(/[òóôõö]/g, 'o')
            .replace(/[ùúûü]/g, 'u')
            .replace(/[ç]/g, 'c')
            .replace(/[ñ]/g, 'n');

          const dbNorm = normalize(dbName);
          const searchNorm = normalize(searchTerm);

          if (dbNorm === searchNorm) return true;
          if (dbNorm.includes(searchNorm) || searchNorm.includes(dbNorm)) return true;

          // Dictionnaire de traductions FR <-> EN
          const translations: Record<string, string[]> = {
            'diabetes': ['diabète', 'diabete'], 'diabète': ['diabetes'],
            'hypertension': ['hypertension artérielle', 'hta'],
            'allergic rhinitis': ['rhinite allergique'], 'rhinite allergique': ['allergic rhinitis'],
            'gout': ['goutte'], 'goutte': ['gout'],
            'hypercholesterolemia': ['hypercholestérolémie'], 'hypercholestérolémie': ['hypercholesterolemia'],
            'asthma': ['asthme'], 'asthme': ['asthma'],
            'metformin': ['metformine'], 'metformine': ['metformin'],
            'glibenclamide': ['glyburide'], 'glyburide': ['glibenclamide'],
            'atorvastatin': ['atorvastatine'], 'atorvastatine': ['atorvastatin'],
            'simvastatin': ['simvastatine'], 'simvastatine': ['simvastatin'],
            'aspirin': ['aspirine'], 'aspirine': ['aspirin'],
            'paracetamol': ['paracétamol', 'acetaminophen'], 'paracétamol': ['paracetamol'],
            'ibuprofen': ['ibuprofène'], 'ibuprofène': ['ibuprofen'],
            'omeprazole': ['oméprazole'], 'oméprazole': ['omeprazole'],
            'insulin': ['insuline'], 'insuline': ['insulin'],
          };

          const searchLower = searchNorm.toLowerCase();
          for (const [key, values] of Object.entries(translations)) {
            if (normalize(key) === searchLower) {
              return values.some(v => dbNorm.includes(normalize(v)));
            }
            if (values.some(v => normalize(v) === searchLower)) {
              return dbNorm.includes(normalize(key));
            }
          }
          return false;
        };

        // ========== PRIORITÉ 1: Tables de liaison ==========

        // 1a. Pathologies depuis tables de liaison
        if (patientData.linked_pathologies?.length && patientData.linked_pathologies.length > 0) {
          console.log('📦 Utilisation des pathologies liées:', patientData.linked_pathologies.length);
          patientData.linked_pathologies.forEach((lp) => {
            if (lp.pathologies?.id && !selectedPathIds.includes(lp.pathologies.id)) {
              selectedPathIds.push(lp.pathologies.id);
              console.log('✅ Pathologie liée:', lp.pathologies.name);
            }
          });
        }

        // 1b. Médicaments depuis tables de liaison
        if (patientData.linked_medications?.length && patientData.linked_medications.length > 0) {
          console.log('📦 Utilisation des médicaments liés:', patientData.linked_medications.length);
          patientData.linked_medications.forEach((lm) => {
            if (lm.medications?.id && !selectedMedIds.includes(lm.medications.id)) {
              selectedMedIds.push(lm.medications.id);
              console.log('✅ Médicament lié:', lm.medications.name);
            }
          });
        }

        // 1c. Symptômes depuis tables de liaison
        if (patientData.linked_symptoms?.length && patientData.linked_symptoms.length > 0) {
          console.log('📦 Utilisation des symptômes liés:', patientData.linked_symptoms.length);
          patientData.linked_symptoms.forEach((ls) => {
            if (ls.symptoms?.id && !selectedSymptIds.includes(ls.symptoms.id)) {
              selectedSymptIds.push(ls.symptoms.id);
              console.log('✅ Symptôme lié:', ls.symptoms.name);
            }
          });
        }

        // 1d. Traitements depuis tables de liaison
        if (patientData.linked_treatments?.length && patientData.linked_treatments.length > 0) {
          console.log('📦 Utilisation des traitements liés:', patientData.linked_treatments.length);
          patientData.linked_treatments.forEach((lt) => {
            if (lt.treatments?.id && !selectedTreatIds.includes(lt.treatments.id)) {
              selectedTreatIds.push(lt.treatments.id);
              console.log('✅ Traitement lié:', lt.treatments.name);
            }
          });
        }

        // ========== PRIORITÉ 2: Fallback sur données texte ==========

        // 2a. Pathologie principale (ancienne méthode)
        if (selectedPathIds.length === 0 && patientData.pathologies?.name) {
          const pathologyName = patientData.pathologies.name;
          console.log('🔍 Recherche pathologie (fallback):', pathologyName);

          const foundPathology = pathologies.find(p => matchesWithNuance(p.name, pathologyName));
          if (foundPathology) {
            selectedPathIds.push(foundPathology.id);
            console.log('✅ Pathologie trouvée:', foundPathology.name);
          }
        }

        // 2. Extraire pathologies depuis medical_notes_nlp
        if (patientData.medical_notes_nlp) {
          const notesText = patientData.medical_notes_nlp.toLowerCase();
          console.log('🔍 Analyse notes médicales');

          const commonPathologies = [
            'diabetes', 'diabète', 'hypertension', 'rhinite', 'rhinitis',
            'gout', 'goutte', 'cholesterol', 'cholestérol'
          ];

          commonPathologies.forEach(term => {
            if (notesText.includes(term.toLowerCase())) {
              const foundPath = pathologies.find(p => matchesWithNuance(p.name, term));
              if (foundPath && !selectedPathIds.includes(foundPath.id)) {
                selectedPathIds.push(foundPath.id);
                console.log('✅ Pathologie trouvée dans notes:', foundPath.name);
              }
            }
          });
        }

        // 3. Extraire médicaments du traitement
        if (patientData.treatment) {
          const treatmentText = patientData.treatment.toLowerCase();
          console.log('🔍 Analyse traitement:', treatmentText);

          const medicationKeywords = [
            'metformin', 'metformine', 'glibenclamide', 'glyburide',
            'lisinopril', 'atorvastatin', 'atorvastatine', 'simvastatin', 'simvastatine',
            'aspirin', 'aspirine', 'paracetamol', 'paracétamol',
            'ibuprofen', 'ibuprofène', 'omeprazole', 'oméprazole',
            'insulin', 'insuline', 'allopurinol', 'colchicine', 'cetirizine', 'cétirizine'
          ];

          medicationKeywords.forEach(medKeyword => {
            if (treatmentText.includes(medKeyword)) {
              const foundMed = medications.find(m =>
                matchesWithNuance(m.name, medKeyword) ||
                (m.substance && matchesWithNuance(m.substance, medKeyword))
              );

              if (foundMed && !selectedMedIds.includes(foundMed.id)) {
                selectedMedIds.push(foundMed.id);
                console.log('✅ Médicament trouvé:', foundMed.name);
              }
            }
          });
        }

        // 4. Sélectionner traitements liés (seulement si pas déjà rempli par les tables de liaison)
        if (selectedTreatIds.length === 0 && selectedPathIds.length > 0) {
          const relatedTreatments = treatments.filter(t =>
            selectedPathIds.includes(t.pathology_id)
          );
          relatedTreatments.slice(0, 5).forEach(t => {
            if (!selectedTreatIds.includes(t.id)) {
              selectedTreatIds.push(t.id);
              console.log('✅ Traitement lié (auto):', t.name);
            }
          });
        }

        // Appliquer les sélections
        setSelectedPathologies(selectedPathIds);
        setSelectedTreatments(selectedTreatIds);
        setSelectedMedications(selectedMedIds);
        setSelectedSymptoms(selectedSymptIds);

        console.log('📊 Résumé:', {
          pathologies: selectedPathIds.length,
          symptômes: selectedSymptIds.length,
          traitements: selectedTreatIds.length,
          médicaments: selectedMedIds.length
        });

        const totalSelected = selectedPathIds.length + selectedSymptIds.length +
          selectedTreatIds.length + selectedMedIds.length;

        if (totalSelected > 0) {
          const parts = [];
          if (selectedPathIds.length > 0) parts.push(`${selectedPathIds.length} pathologie(s)`);
          if (selectedSymptIds.length > 0) parts.push(`${selectedSymptIds.length} symptôme(s)`);
          if (selectedTreatIds.length > 0) parts.push(`${selectedTreatIds.length} traitement(s)`);
          if (selectedMedIds.length > 0) parts.push(`${selectedMedIds.length} médicament(s)`);

          toast.success(
            `${totalSelected} éléments pré-sélectionnés : ${parts.join(', ')}`,
            { duration: 5000 }
          );
        } else {
          toast.warning(
            'Aucun élément correspondant trouvé. Sélectionnez manuellement.',
            { duration: 5000 }
          );
        }

        setTimeout(() => {
          setFadeOut(true);
          setTimeout(() => {
            setShowLoader(false);
            setIsAutoSelecting(false);
          }, 700);
        }, 2000);

      } catch (err) {
        console.error('❌ Erreur pré-sélection:', err);
        toast.error('Erreur lors de la pré-sélection automatique');
        setIsAutoSelecting(false);
        setShowLoader(false);
      }
    };

    autoSelectPatientData();
  }, [patientData, loading, pathologies, treatments, medications, displayedJob]);

  const toggleSelection = (
    id: string,
    selected: string[],
    setSelected: React.Dispatch<React.SetStateAction<string[]>>
  ) => {
    if (selected.includes(id)) {
      setSelected(selected.filter(s => s !== id));
    } else {
      setSelected([...selected, id]);
    }
  };

  // Sélectionner/Désélectionner tous les éléments filtrés
  const selectAllFiltered = (
    filteredItems: { id: string }[],
    selected: string[],
    setSelected: React.Dispatch<React.SetStateAction<string[]>>
  ) => {
    const filteredIds = filteredItems.map(item => item.id);
    const allSelected = filteredIds.every(id => selected.includes(id));

    if (allSelected) {
      // Désélectionner tous les filtrés
      setSelected(selected.filter(id => !filteredIds.includes(id)));
    } else {
      // Sélectionner tous les filtrés
      const newSelected = [...new Set([...selected, ...filteredIds])];
      setSelected(newSelected);
    }
  };

  const areAllFilteredSelected = (
    filteredItems: { id: string }[],
    selected: string[]
  ) => {
    if (filteredItems.length === 0) return false;
    return filteredItems.every(item => selected.includes(item.id));
  };

  const recordedVaricellaWarning = needsVaricellaWarning(displayedElements.filter(e => e.type === 'pathology').map(e => e.name));
  const draftVaricellaWarning = useMemo(() => selectionScope === scopeKey && needsVaricellaWarning(
    pathologies.filter(p => storedPathologies.includes(p.id)).map(p => p.name)
  ), [pathologies, storedPathologies, selectionScope, scopeKey]);
  const showReport = viewMode === 'list' || graphMatchesSnapshot;
  const showRecordedWarning = showReport && recordedVaricellaWarning;
  const selectedMedicineNames = showRecordedWarning
    ? displayedElements.filter(e => e.type === 'medication' || e.type === 'treatment').map(e => e.name)
    : draftVaricellaWarning ? [...medications.filter(m => selectedMedications.includes(m.id)),
        ...treatments.filter(t => selectedTreatments.includes(t.id))].map(e => e.name) : [];
  const dangerLinks = showReport ? (result?.causalLinks ?? []).filter(link => clinicalDangerLabel(link)) : [];

  const getTotalSelected = () =>
    selectedPathologies.length + selectedSymptoms.length + selectedTreatments.length + selectedMedications.length;

  const buildAnalysisRequestBody = (selected?: {
    pathologyIds?: string[]; symptomIds?: string[];
    treatmentIds?: string[]; medicationIds?: string[];
  }) => {
    const chosenPathologies = selected?.pathologyIds ?? selectedPathologies;
    const chosenSymptoms = selected?.symptomIds ?? selectedSymptoms;
    const chosenTreatments = selected?.treatmentIds ?? selectedTreatments;
    const chosenMedications = selected?.medicationIds ?? selectedMedications;
    const dbPathologyIds = chosenPathologies.filter(id => !pathologies.find(p => p.id === id && p.category === 'NCBI'));
    const extPathologies = chosenPathologies
      .map(id => pathologies.find(p => p.id === id && p.category === 'NCBI'))
      .filter(Boolean);

    const dbSymptomIds = chosenSymptoms.filter(id => !symptoms.find(s => s.id === id && s.body_system === 'NCBI'));
    const extSymptoms = chosenSymptoms
      .map(id => symptoms.find(s => s.id === id && s.body_system === 'NCBI'))
      .filter(Boolean);

    const dbMedicationIds = chosenMedications.filter(id => !medications.find(m => m.id === id && !m.atc_code));
    const extMedications = chosenMedications
      .map(id => medications.find(m => m.id === id && !m.atc_code))
      .filter(Boolean);
    const dbTreatmentIds = chosenTreatments.filter(id => !treatments.find(item => item.id === id && item.isExternal));
    const extTreatments = chosenTreatments.map(id => treatments.find(item => item.id === id && item.isExternal)).filter(Boolean);

    return {
      pathologyIds: dbPathologyIds,
      symptomIds: dbSymptomIds,
      treatmentIds: dbTreatmentIds,
      medicationIds: dbMedicationIds,
      externalPathologies: extPathologies,
      externalSymptoms: extSymptoms,
      externalTreatments: extTreatments,
      externalMedications: extMedications
    };
  };

  // Cross-data investigations always run on the durable server OpenAI
  // workflow, independently of the user's optional local LLM preference.
  const runAnalysis = async (visibleIds?: {
    pathologyIds?: string[]; symptomIds?: string[];
    treatmentIds?: string[]; medicationIds?: string[];
    elements?: GraphEntity[];
  }) => {
    if (matrix.busy || matrixActive) return;
    const catalogue: GraphEntity[] = [
      ...pathologies.map(item => ({ ...item, type: 'pathology' as const })),
      ...symptoms.map(item => ({ ...item, type: 'symptom' as const })),
      ...treatments.map(item => ({ ...item, type: 'treatment' as const })),
      ...medications.map(item => ({ ...item, type: 'medication' as const })),
    ];
    const initialRequest = buildAnalysisRequestBody(visibleIds);
    const request = visibleIds?.elements ? reconcileGraphSelectionRequest(initialRequest, visibleIds.elements, catalogue) : initialRequest;
    const count = (request.pathologyIds.length + request.externalPathologies.length +
      request.symptomIds.length + request.externalSymptoms.length +
      request.treatmentIds.length + request.externalTreatments.length + request.medicationIds.length + request.externalMedications.length);
    if (count < 2) {
      toast.error('Sélectionnez au moins 2 éléments pour une analyse OpenAI');
      return;
    }
    setError(null);
    await matrix.submit('matrix.start', request);
  };

  const runTreatmentSchemaGeneration = async () => {
    if (!result) {
      toast.error('Lancez d’abord une analyse des liens avant de générer les schémas alternatifs');
      return;
    }

    setGeneratingTreatmentSchemas(true);
    setAnalysisProgress(null);
    setError(null);

    try {
      const { data, error: fnError } = await invokeCrossCloud('cross-data-analyzer', {
        ...(displayedJob?.selection ?? buildAnalysisRequestBody()),
        analysisMode: 'treatment_schemas',
        currentAnalysis: result,
        async: true,
      });

      if (fnError) throw fnError;
      if (data.error) throw new Error(data.error);

      const resolvedData = await resolveAIJob<{
        treatmentSchemas?: TreatmentSchema[];
        analysis?: AnalysisResult;
      }>(invokeCrossCloud, 'cross-data-analyzer', data, {
        onProgress: setAnalysisProgress,
      });

      const treatmentSchemas = resolvedData.treatmentSchemas || resolvedData.analysis?.treatmentSchemas || [];
      setResult(prev => prev ? {
        ...prev,
        treatmentSchemas,
        schemaComparison: resolvedData.analysis?.schemaComparison || prev.schemaComparison,
      } : prev);
      toast.success(`${treatmentSchemas.length} schéma(s) thérapeutique(s) alternatif(s) généré(s)`);
    } catch (err) {
      console.error('Erreur génération schémas alternatifs:', err);
      setError(err instanceof Error ? err.message : 'Erreur lors de la génération des schémas thérapeutiques alternatifs.');
    } finally {
      setGeneratingTreatmentSchemas(false);
      setAnalysisProgress(null);
    }
  };



  const getTypeLabel = (type: string) => {
    switch (type) {
      case 'symptom': return 'Symptôme';
      case 'pathology': return 'Pathologie';
      case 'treatment': return 'Traitement';
      case 'medication': return 'Médicament';
      default: return type;
    }
  };

  const getSeverityLabel = (severity: string) => {
    switch (severity) {
      case 'mild': return 'Légère';
      case 'moderate': return 'Modérée';
      case 'severe': return 'Sévère';
      case 'critical': return 'Critique';
      default: return severity;
    }
  };

  const getTreatmentTypeLabel = (type: string) => {
    switch (type) {
      case 'medication': return 'Médicament';
      case 'surgery': return 'Chirurgie';
      case 'therapy': return 'Thérapie';
      case 'lifestyle': return 'Mode de vie';
      case 'other': return 'Autre';
      default: return type;
    }
  };

  const getAtcGroupLabel = (code: string) => {
    const labels: Record<string, string> = {
      'A': 'A - Appareil digestif',
      'B': 'B - Sang et organes hématopoïétiques',
      'C': 'C - Système cardiovasculaire',
      'D': 'D - Dermatologie',
      'G': 'G - Système génito-urinaire',
      'H': 'H - Hormones systémiques',
      'J': 'J - Anti-infectieux',
      'L': 'L - Antinéoplasiques',
      'M': 'M - Système musculo-squelettique',
      'N': 'N - Système nerveux',
      'P': 'P - Antiparasitaires',
      'R': 'R - Système respiratoire',
      'S': 'S - Organes sensoriels',
      'V': 'V - Divers'
    };
    return labels[code] || code;
  };

  const resetPathologyFilters = () => {
    setSearchPathologies('');
    setFilterPathologyCategory('all');
    setFilterPathologySpecialty('all');
    setFilterPathologySeverity('all');
  };

  const resetSymptomFilters = () => {
    setSearchSymptoms('');
    setFilterSymptomBodySystem('all');
  };

  const resetTreatmentFilters = () => {
    setSearchTreatments('');
    setFilterTreatmentType('all');
  };

  const resetMedicationFilters = () => {
    setSearchMedications('');
    setFilterMedicationAtc('all');
  };



  const hasPathologyFilters = searchPathologies || filterPathologyCategory !== 'all' ||
    filterPathologySpecialty !== 'all' || filterPathologySeverity !== 'all';
  const hasSymptomFilters = searchSymptoms || filterSymptomBodySystem !== 'all';
  const hasTreatmentFilters = searchTreatments || filterTreatmentType !== 'all';
  const hasMedicationFilters = searchMedications || filterMedicationAtc !== 'all';

  // Gestion du fade-out du loader
  useEffect(() => {
    if (!loading && !isAutoSelecting) {
      setFadeOut(true);
      const timer = setTimeout(() => setShowLoader(false), 700);
      return () => clearTimeout(timer);
    }
  }, [loading, isAutoSelecting]);

  return (
    <div className="relative min-h-[600px]">
      {showLoader && (
        <div className={`absolute inset-0 z-50 transition-all duration-700 ease-in-out ${fadeOut ? 'opacity-0 scale-95 pointer-events-none' : 'opacity-100 scale-100'}`}>
          <VideoLoader />
        </div>
      )}

      <Card className="h-full border-none shadow-none">
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Brain className="h-5 w-5 text-primary" />
                {t('Analyse IA Cross-Data')}
              </CardTitle>
              <div className="flex items-center gap-2 mt-1 text-sm text-muted-foreground">
                <Globe className="h-4 w-4" />
                {t('Recherche médicale des relations entre tous les éléments sélectionnés dans les sources spécialisées')}
                {medicalStats && (
                  <Badge variant="outline" className="ml-2 bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300 border-blue-200 dark:border-blue-800">
                    <Database className="h-3 w-3 mr-1" />
                    {(medicalStats.total / 1000000).toFixed(1)}M+ données médicales
                  </Badge>
                )}
              </div>
            </div>
            {/* Boutons de mode de vue */}
            <div className="flex gap-1 p-1 bg-muted rounded-lg">
              <Button
                variant={viewMode === 'list' ? 'default' : 'ghost'}
                size="sm"
                onClick={() => setViewMode('list')}
                className="gap-2"
              >
                <LayoutGrid className="h-4 w-4" />
                Liste
              </Button>
              <Button
                variant={viewMode === 'network' ? 'default' : 'ghost'}
                size="sm"
                onClick={() => setViewMode('network')}
                className="gap-2"
              >
                <Network className="h-4 w-4" />
                Graphique
              </Button>
            </div>
          </div>
          <div className="flex gap-2 text-xs text-muted-foreground mt-2 flex-wrap">
            {medicalStats ? (
              <>
                <Badge variant="outline" className="bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/30" title="Source: CMS.gov (ICD-10)">
                  {(medicalStats.diagnoses.count / 1000).toFixed(1)}k Diagnostics
                </Badge>
                <Badge variant="outline" className="bg-red-500/10 text-red-700 dark:text-red-300 border-red-500/30" title="Source: OpenFDA">
                  {(medicalStats.adverseEvents.count / 1000000).toFixed(1)}M Événements Indés.
                </Badge>
                <Badge variant="outline" className="bg-orange-500/10 text-orange-700 dark:text-orange-300 border-orange-500/30" title="Source: FDA + DrugBank">
                  {(medicalStats.medications.count / 1000).toFixed(0)}k+ Médicaments
                </Badge>
                <Badge variant="outline" title="Source: DrugBank 6.0" className="bg-purple-500/10 text-purple-700 dark:text-purple-300 border-purple-500/30">
                  {(medicalStats.interactions.count / 1000000).toFixed(1)}M+ Interactions
                </Badge>
              </>
            ) : (
              <>
                <Badge variant="outline">{pathologies.length} {t('pathologies')}</Badge>
                <Badge variant="outline">{symptoms.length} {t('symptômes')}</Badge>
                <Badge variant="outline">{treatments.length} {t('traitements')}</Badge>
                <Badge variant="outline" className="bg-orange-500/10 border-orange-500/30">{medications.length} {t('médicaments')}</Badge>
              </>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-6">
          {(showRecordedWarning || (viewMode === 'list' && draftVaricellaWarning)) && (
            <section role="alert" className="space-y-1 rounded-md border-2 border-destructive bg-destructive/5 p-4">
              <h3 className="flex items-center gap-2 font-bold text-destructive"><AlertTriangle aria-hidden="true" /> Danger de varicelle grave en cas d’immunosuppression</h3>
              <p className="text-sm">{showRecordedWarning ? 'Analyse affichée' : 'Nouvelle sélection'} · Varicelle et syndrome néphrotique</p>
              <p className="text-sm">{selectedMedicineNames.length
                ? 'Traitements sélectionnés à vérifier : ' + selectedMedicineNames.map(frenchMedicalLabel).join(', ')
                : 'Traitement immunosuppresseur en cours : information à vérifier.'}</p>
              <p>Vérifier le traitement en cours, la dose de corticoïdes, l’immunité contre la varicelle et la date du contact. En cas d’exposition réelle sous immunosuppresseur, contacter rapidement l’équipe soignante.</p>
              <a className="underline" href="https://pmc.ncbi.nlm.nih.gov/articles/PMC9589698/" target="_blank" rel="noreferrer">Recommandations de néphrologie pédiatrique (IPNA)</a>
            </section>
          )}
          {dangerLinks.length > 0 && (
            <section role="alert" className="space-y-2 rounded-md border-2 border-destructive bg-destructive/5 p-4">
              <h3 className="flex items-center gap-2 font-bold text-destructive"><AlertTriangle aria-hidden="true" /> Alertes de danger de l’analyse affichée</h3>
              <ul className="space-y-2">{groupRiskPairs(dangerLinks).map((group, index) => (
                <li key={index}>
                  <strong>{clinicalDangerLabel(group[0])} · {frenchMedicalLabel(group[0].from)} × {frenchMedicalLabel(group[0].to)}</strong>
                  {group.map((link, detail) => <div key={detail} className="mt-2">
                  <p className="text-sm font-medium">{relationPresentation(link).label}</p>
                  <p className="text-sm">{link.evidence}</p>
                  {link.contextLimitations?.map((limit, i) => <p key={i} className="text-sm">{limit}</p>)}
                  {clinicalSourceUrls([...(link.webSources ?? []), ...(link.evidenceQuotes ?? []).map(q => q.url)]).map((url, i) =>
                    <a key={url} className="mr-2 text-sm underline" href={url} target="_blank" rel="noreferrer">Source {i + 1}</a>)}
                  </div>)}
                </li>
              ))}</ul>
            </section>
          )}
          {displayedJob && (
            <div className="rounded-md border p-3 space-y-2">
              <p className="text-xs font-medium">Analyse enregistrée · {displayedElements.length} éléments</p>
              <p role="status">{displayedJob.progress_message}</p>
              {displayedJob.error_message && <p>{displayedJob.error_message}</p>}
              <p className="text-xs text-muted-foreground">Recherche web spécialisée · chaque paire examinée dans les deux sens. Les propositions nécessitent une validation médicale.</p>
              {result?.requiresReanalysis && <Button disabled={matrix.busy || Boolean(matrixActive)}
                onClick={() => matrix.submit('matrix.start', displayedJob!.selection)}>
                Réanalyser la sélection avec le moteur corrigé
              </Button>}
              {matrixResume && !result?.requiresReanalysis && <Button disabled={matrix.busy} onClick={() => matrix.submit('matrix.resume', { jobId: displayedJob.id })}>
                Reprendre l’analyse
              </Button>}
            </div>
          )}
          {matrix.error && <p role="alert" className="text-destructive">{matrix.error}</p>}
          {result?.agentReview && (viewMode !== 'network' || graphMatchesSnapshot) && <AgentCrossAnalysisPanel review={result.agentReview} />}
          {/* Mode Graphique en Réseau */}
          {viewMode === 'network' ? (
            <RiskNetworkGraph
              key={scopeKey}
              externalPathologies={pathologies}
              externalSymptoms={symptoms}
              externalTreatments={treatments}
              externalMedications={medications}
              selectedPathologyIds={selectedPathologies}
              selectedSymptomIds={selectedSymptoms}
              selectedTreatmentIds={selectedTreatments}
              selectedMedicationIds={selectedMedications}
              analysisResultFromParent={result}
              analysisSnapshot={displayedJob ? { jobId: displayedJob.id, elements: displayedElements, selection: displayedJob.selection } : null}
              onSnapshotMatchChange={setGraphMatchesSnapshot}
              onAnalysisResultChange={incoming => setResult(ensureAnalysisShape(incoming as unknown as Parameters<typeof ensureAnalysisShape>[0]))}
              onAnalyzeWithOpenAI={runAnalysis}
              onGenerateTreatmentSchemas={undefined}
              isGeneratingTreatmentSchemas={generatingTreatmentSchemas}
            />
          ) : (
            <>
              {/* Panneaux de sélection */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                {/* Pathologies */}
                <div className="space-y-2 border rounded-lg p-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 font-medium">
                      <Stethoscope className="h-4 w-4 text-purple-500" />
                      Pathologies ({selectedPathologies.length})
                    </div>
                    <span className="text-xs text-muted-foreground">
                      {filteredPathologies.length} / {medicalStats?.diagnoses?.count ? (medicalStats.diagnoses.count / 1000).toFixed(1) + 'k' : pathologies.length}
                    </span>
                  </div>

                  {/* Recherche textuelle */}
                  <div className="relative flex gap-1">
                    <div className="relative flex-1">
                      <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                      <Input
                        placeholder={t('Rechercher...')}
                        value={searchPathologies}
                        onChange={(e) => setSearchPathologies(e.target.value)}
                        className="pl-8 pr-8 h-8 text-sm"

                        onKeyDown={(e) => e.key === 'Enter' && searchExternalConcepts(searchPathologies, 'pathology')}
                      />
                      {isSearchingWeb && searchPathologies.length >= 3 && (
                        <div className="absolute right-8 top-1/2 -translate-y-1/2">
                          <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
                        </div>
                      )}
                      {searchPathologies && (
                        <button
                          onClick={() => setSearchPathologies('')}
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      )}

                      {/* Global Search Trigger in Input */}
                      <Button
                        size="icon"
                        variant="ghost"
                        className="absolute right-8 top-1/2 -translate-y-1/2 h-6 w-6 text-muted-foreground hover:text-blue-500"
                        title="Rechercher dans la base mondiale (ICD-10 + PubMed)"
                        onClick={() => searchExternalConcepts(searchPathologies, 'pathology')}
                        disabled={searchPathologies.length < 3}
                      >
                        <Globe className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>

                  {/* Filtres avancés */}
                  <div className="space-y-1.5">
                    <Select value={filterPathologyCategory} onValueChange={setFilterPathologyCategory}>
                      <SelectTrigger className="h-7 text-xs">
                        <SelectValue placeholder={t('Catégorie')} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">{t('Toutes catégories')}</SelectItem>
                        {pathologyCategories.map(cat => (
                          <SelectItem key={cat} value={cat}>{cat}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    <Select value={filterPathologySpecialty} onValueChange={setFilterPathologySpecialty}>
                      <SelectTrigger className="h-7 text-xs">
                        <SelectValue placeholder={t('Spécialité')} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">{t('Toutes spécialités')}</SelectItem>
                        {pathologySpecialties.map(spec => (
                          <SelectItem key={spec} value={spec}>{spec}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    <Select value={filterPathologySeverity} onValueChange={setFilterPathologySeverity}>
                      <SelectTrigger className="h-7 text-xs">
                        <SelectValue placeholder={t('Sévérité')} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">{t('Toutes sévérités')}</SelectItem>
                        {pathologySeverities.map(sev => (
                          <SelectItem key={sev} value={sev}>{getSeverityLabel(sev)}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  {/* Actions groupées */}
                  <div className="flex items-center justify-between gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => selectAllFiltered(filteredPathologies, selectedPathologies, setSelectedPathologies)}
                    >
                      {areAllFilteredSelected(filteredPathologies, selectedPathologies) ? (
                        <><Square className="h-3 w-3 mr-1" /> Tout désélect.</>
                      ) : (
                        <><CheckSquare className="h-3 w-3 mr-1" /> Tout sélect.</>
                      )}
                    </Button>
                    {hasPathologyFilters && (
                      <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={resetPathologyFilters}>
                        <X className="h-3 w-3 mr-1" /> Réinit. filtres
                      </Button>
                    )}
                  </div>

                  <div className="h-40 border rounded-md">
                    {filteredPathologies.length === 0 ? (
                      <>
                        <p className="text-sm text-muted-foreground text-center py-4">Aucun résultat</p>

                        {/* Global Search Button in Empty State */}
                        <div className="p-2 flex justify-center">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => searchExternalConcepts(searchPathologies, 'pathology')}
                            disabled={searchPathologies.length < 3}
                            className="w-full border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 dark:bg-blue-900/20 dark:border-blue-800 dark:text-blue-300"
                          >
                            <Globe className="h-3 w-3 mr-2" />
                            Rechercher "{searchPathologies || '...'}" dans la base mondiale
                          </Button>
                        </div>
                      </>
                    ) : (
                      <Virtuoso
                        style={{ height: '100%' }}
                        data={filteredPathologies}
                        itemContent={(_, p) => (
                          <div className="flex items-center gap-2 p-2 hover:bg-muted/50 rounded-sm">
                            <Checkbox
                              id={`pathology-${p.id}`}
                              checked={selectedPathologies.includes(p.id)}
                              onCheckedChange={() => toggleSelection(p.id, selectedPathologies, setSelectedPathologies)}
                            />
                            <label
                              htmlFor={`pathology-${p.id}`}
                              className="text-sm cursor-pointer truncate flex-1 flex items-center gap-2"
                              title={p.name}
                            >
                              {p.name}
                              {p.isExternal && (
                                <Badge variant="secondary" className="h-4 px-1 text-[10px] bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 flex items-center gap-0.5">
                                  <Globe className="h-2.5 w-2.5" />
                                  NCBI
                                </Badge>
                              )}
                            </label>
                          </div>
                        )}
                      />
                    )}
                  </div>
                </div>

                {/* Symptômes */}
                <div className="space-y-2 border rounded-lg p-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 font-medium">
                      <Activity className="h-4 w-4 text-blue-500" />
                      {t('Symptômes')} ({selectedSymptoms.length})
                    </div>
                    <span className="text-xs text-muted-foreground">
                      {filteredSymptoms.length} / {medicalStats?.adverseEvents?.count ? (medicalStats.adverseEvents.count / 1000000).toFixed(1) + 'M' : symptoms.length}
                    </span>
                  </div>

                  {/* Recherche textuelle */}
                  <div className="relative flex gap-1">
                    <div className="relative flex-1">
                      <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                      <Input
                        placeholder={t('Rechercher...')}
                        value={searchSymptoms}
                        onChange={(e) => setSearchSymptoms(e.target.value)}
                        className="pl-8 pr-8 h-8 text-sm"

                        onKeyDown={(e) => e.key === 'Enter' && searchExternalConcepts(searchSymptoms, 'symptom')}
                      />
                      {isSearchingWeb && searchSymptoms.length >= 3 && (
                        <div className="absolute right-8 top-1/2 -translate-y-1/2">
                          <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
                        </div>
                      )}
                      {searchSymptoms && (
                        <button
                          onClick={() => setSearchSymptoms('')}
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      )}

                      {/* Global Search Trigger in Input */}
                      <Button
                        size="icon"
                        variant="ghost"
                        className="absolute right-8 top-1/2 -translate-y-1/2 h-6 w-6 text-muted-foreground hover:text-blue-500"
                        title="Rechercher dans la base mondiale (OpenFDA)"
                        onClick={() => searchExternalConcepts(searchSymptoms, 'symptom')}
                        disabled={searchSymptoms.length < 3}
                      >
                        <Globe className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>



                  {/* Filtre par système corporel */}
                  <Select value={filterSymptomBodySystem} onValueChange={setFilterSymptomBodySystem}>
                    <SelectTrigger className="h-7 text-xs">
                      <SelectValue placeholder={t('Système corporel')} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">{t('Tous systèmes')}</SelectItem>
                      {symptomBodySystems.map(sys => (
                        <SelectItem key={sys} value={sys}>{sys}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  {/* Actions groupées */}
                  <div className="flex items-center justify-between gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => selectAllFiltered(filteredSymptoms, selectedSymptoms, setSelectedSymptoms)}
                    >
                      {areAllFilteredSelected(filteredSymptoms, selectedSymptoms) ? (
                        <><Square className="h-3 w-3 mr-1" /> {t('Tout désélect.')}</>
                      ) : (
                        <><CheckSquare className="h-3 w-3 mr-1" /> {t('Tout sélect.')}</>
                      )}
                    </Button>
                    {hasSymptomFilters && (
                      <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={resetSymptomFilters}>
                        <X className="h-3 w-3 mr-1" /> Réinit. filtres
                      </Button>
                    )}
                  </div>

                  <div className="h-40 border rounded-md">
                    {filteredSymptoms.length === 0 ? (
                      <>
                        <p className="text-sm text-muted-foreground text-center py-4">{t('Aucun résultat')}</p>

                        {/* Global Search Button in Empty State */}
                        <div className="p-2 flex justify-center">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => searchExternalConcepts(searchSymptoms, 'symptom')}
                            disabled={searchSymptoms.length < 3}
                            className="w-full border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 dark:bg-blue-900/20 dark:border-blue-800 dark:text-blue-300"
                          >
                            <Globe className="h-3 w-3 mr-2" />
                            Rechercher "{searchSymptoms || '...'}" sur OpenFDA
                          </Button>
                        </div>
                      </>
                    ) : (
                      <Virtuoso
                        style={{ height: '100%' }}
                        data={filteredSymptoms}
                        itemContent={(_, s) => (
                          <div className="flex items-center gap-2 p-2 hover:bg-muted/50 rounded-sm">
                            <Checkbox
                              id={`symptom-${s.id}`}
                              checked={selectedSymptoms.includes(s.id)}
                              onCheckedChange={() => toggleSelection(s.id, selectedSymptoms, setSelectedSymptoms)}
                            />
                            <label
                              htmlFor={`symptom-${s.id}`}
                              className="text-sm cursor-pointer truncate flex-1 flex items-center gap-2"
                              title={s.name}
                            >
                              {s.name}
                              {s.isExternal && (
                                <Badge variant="secondary" className="h-4 px-1 text-[10px] bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 flex items-center gap-0.5">
                                  <Globe className="h-2.5 w-2.5" />
                                  NCBI
                                </Badge>
                              )}
                            </label>
                          </div>
                        )}
                      />
                    )}
                  </div>
                </div>

                {/* Traitements */}
                <div className="space-y-2 border rounded-lg p-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 font-medium">
                      <Pill className="h-4 w-4 text-green-500" />
                      {t('Traitements')} ({selectedTreatments.length})
                    </div>
                    <span className="text-xs text-muted-foreground">
                      {filteredTreatments.length}/{treatments.length}
                    </span>
                  </div>

                  {/* Recherche textuelle */}
                  <div className="relative">
                    <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input
                      placeholder={t('Rechercher...')}
                      value={searchTreatments}
                      onChange={(e) => setSearchTreatments(e.target.value)}
                      className="pl-8 pr-8 h-8 text-sm"
                    />
                    {searchTreatments && (
                      <button
                        onClick={() => setSearchTreatments('')}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    )}
                  </div>

                  {/* Filtre par type de traitement */}
                  <Select value={filterTreatmentType} onValueChange={setFilterTreatmentType}>
                    <SelectTrigger className="h-7 text-xs">
                      <SelectValue placeholder={t('Type de traitement')} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">{t('Tous types')}</SelectItem>
                      {treatmentTypes.map(type => (
                        <SelectItem key={type} value={type}>{getTreatmentTypeLabel(type)}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  {/* Actions groupées */}
                  <div className="flex items-center justify-between gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => selectAllFiltered(filteredTreatments, selectedTreatments, setSelectedTreatments)}
                    >
                      {areAllFilteredSelected(filteredTreatments, selectedTreatments) ? (
                        <><Square className="h-3 w-3 mr-1" /> {t('Tout désélect.')}</>
                      ) : (
                        <><CheckSquare className="h-3 w-3 mr-1" /> {t('Tout sélect.')}</>
                      )}
                    </Button>
                    {hasTreatmentFilters && (
                      <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={resetTreatmentFilters}>
                        <X className="h-3 w-3 mr-1" /> Réinit. filtres
                      </Button>
                    )}
                  </div>

                  <div className="h-40 border rounded-md">
                    {filteredTreatments.length === 0 ? (
                      <p className="text-sm text-muted-foreground text-center py-4">{t('Aucun résultat')}</p>
                    ) : (
                      <Virtuoso
                        style={{ height: '100%' }}
                        data={filteredTreatments}
                        itemContent={(_, tr) => (
                          <div className="flex items-center gap-2 p-2 hover:bg-muted/50 rounded-sm">
                            <Checkbox
                              id={`treatment-${tr.id}`}
                              checked={selectedTreatments.includes(tr.id)}
                              onCheckedChange={() => toggleSelection(tr.id, selectedTreatments, setSelectedTreatments)}
                            />
                            <label
                              htmlFor={`treatment-${tr.id}`}
                              className="text-sm cursor-pointer truncate flex-1"
                              title={tr.name}
                            >
                              {tr.name}
                            </label>
                          </div>
                        )}
                      />
                    )}
                  </div>
                </div>

                {/* Médicaments */}
                <div className="space-y-2 border rounded-lg p-3 border-orange-500/30">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 font-medium">
                      <Tablets className="h-4 w-4 text-orange-500" />
                      {t('Médicaments')} ({selectedMedications.length})
                    </div>
                    <span className="text-xs text-muted-foreground">
                      {filteredMedications.length} / {medicalStats?.medications?.count ? (medicalStats.medications.count / 1000).toFixed(0) + 'k' : medications.length}
                    </span>
                  </div>

                  {/* Recherche textuelle */}
                  <div className="relative flex gap-1">
                    <div className="relative flex-1">
                      <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                      <Input
                        placeholder={t('Nom ou substance...')}
                        value={searchMedications}
                        onChange={(e) => setSearchMedications(e.target.value)}
                        className="pl-8 pr-8 h-8 text-sm"
                        onKeyDown={(e) => e.key === 'Enter' && searchExternalConcepts(searchMedications, 'medication')}
                      />
                      {isSearchingWeb && searchMedications.length >= 3 && (
                        <div className="absolute right-8 top-1/2 -translate-y-1/2">
                          <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
                        </div>
                      )}
                      {searchMedications && (
                        <button
                          onClick={() => setSearchMedications('')}
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      )}

                      {/* Global Search Trigger in Input */}
                      <Button
                        size="icon"
                        variant="ghost"
                        className="absolute right-8 top-1/2 -translate-y-1/2 h-6 w-6 text-muted-foreground hover:text-blue-500"
                        title="Rechercher dans la base mondiale (DrugBank)"
                        onClick={() => searchExternalConcepts(searchMedications, 'medication')}
                        disabled={searchMedications.length < 3}
                      >
                        <Globe className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>

                  {/* Filtre par groupe ATC */}
                  <Select value={filterMedicationAtc} onValueChange={setFilterMedicationAtc}>
                    <SelectTrigger className="h-7 text-xs">
                      <SelectValue placeholder={t('Groupe ATC')} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">{t('Tous groupes ATC')}</SelectItem>
                      {medicationAtcCodes.map(code => (
                        <SelectItem key={code} value={code}>{getAtcGroupLabel(code)}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  {/* Actions groupées */}
                  <div className="flex items-center justify-between gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => selectAllFiltered(filteredMedications, selectedMedications, setSelectedMedications)}
                    >
                      {areAllFilteredSelected(filteredMedications, selectedMedications) ? (
                        <><Square className="h-3 w-3 mr-1" /> {t('Tout désélect.')}</>
                      ) : (
                        <><CheckSquare className="h-3 w-3 mr-1" /> {t('Tout sélect.')}</>
                      )}
                    </Button>
                    {hasMedicationFilters && (
                      <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={resetMedicationFilters}>
                        <X className="h-3 w-3 mr-1" /> Réinit. filtres
                      </Button>
                    )}
                  </div>

                  <div className="h-40 border rounded-md">
                    {filteredMedications.length === 0 ? (
                      <>
                        <p className="text-sm text-muted-foreground text-center py-4">
                          {medications.length === 0 ? t('Scrapez Compendium.ch pour ajouter des médicaments') : t('Aucun résultat')}
                        </p>

                        {/* Global Search Button in Empty State */}
                        <div className="p-2 flex justify-center">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => searchExternalConcepts(searchMedications, 'medication')}
                            disabled={searchMedications.length < 3}
                            className="w-full border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 dark:bg-blue-900/20 dark:border-blue-800 dark:text-blue-300"
                          >
                            <Globe className="h-3 w-3 mr-2" />
                            Rechercher "{searchMedications || '...'}" sur DrugBank
                          </Button>
                        </div>
                      </>
                    ) : (
                      <Virtuoso
                        style={{ height: '100%' }}
                        data={filteredMedications}
                        itemContent={(_, m) => (
                          <div className="flex items-center gap-2 p-2 hover:bg-muted/50 rounded-sm">
                            <Checkbox
                              id={`medication-${m.id}`}
                              checked={selectedMedications.includes(m.id)}
                              onCheckedChange={() => toggleSelection(m.id, selectedMedications, setSelectedMedications)}
                            />
                            <label
                              htmlFor={`medication-${m.id}`}
                              className="text-sm cursor-pointer truncate flex-1"
                              title={`${m.name}${m.substance ? ` (${m.substance})` : ''}`}
                            >
                              {m.name}
                              {m.atc_code && <span className="text-xs text-muted-foreground ml-1">[{m.atc_code}]</span>}
                              {m.isExternal && (
                                <Badge variant="secondary" className="h-4 px-1 text-[10px] bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 flex items-center gap-0.5 ml-1">
                                  <Globe className="h-2.5 w-2.5" />
                                  NCBI
                                </Badge>
                              )}
                            </label>
                          </div>
                        )}
                      />
                    )}
                  </div>
                </div >
              </div >

              {/* Bouton d'analyse */}
              < div className="flex items-center justify-between" >
                <p className="text-sm text-muted-foreground">
                  {displayedJob ? `${displayedElements.length} éléments dans l’analyse affichée · ` : ''}{getTotalSelected()} dans la nouvelle sélection
                </p>
                <Button
                  onClick={() => { void runAnalysis(); }}
                  disabled={matrix.busy || Boolean(matrixActive) || getTotalSelected() < 2}
                >
                  {matrixActive ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      Analyse en cours...
                    </>
                  ) : (
                    <>
                      <Brain className="h-4 w-4 mr-2" />
                      Analyser les relations
                    </>
                  )}
                </Button>
              </div >

              {analysisProgress && (
                <div className="rounded-md border bg-muted/30 p-3 text-sm text-muted-foreground">
                  <div className="flex items-center justify-between gap-3">
                    <span>{analysisProgress.message || 'Analyse IA en cours...'}</span>
                    <span className="font-medium text-foreground">{analysisProgress.progress}%</span>
                  </div>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-primary transition-all"
                      style={{ width: `${Math.max(5, Math.min(100, analysisProgress.progress))}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Erreur */}
              {
                error && (
                  <div className="flex items-center gap-2 p-4 bg-destructive/10 border border-destructive/30 rounded-lg">
                    <AlertTriangle className="h-5 w-5 text-destructive" />
                    <p className="text-sm text-destructive">{error}</p>
                  </div>
                )
              }

              {/* Matrice des Relations */}
              <RelationshipMatrix
                key={`${scopeKey}:${displayedJob?.id ?? 'selection'}`}
                pathologies={pathologies}
                symptoms={symptoms}
                treatments={treatments}
                medications={medications}
                selectedPathologies={selectedPathologies}
                selectedSymptoms={selectedSymptoms}
                selectedTreatments={selectedTreatments}
                selectedMedications={selectedMedications}
                snapshot={displayedJob?.result_payload}
                analysisResult={result}
              />

              {/* Résultats */}
              {
                result && (
                  <div className="space-y-6 pt-4 border-t">
                    {/* Résumé */}
                    <div className="p-4 bg-muted/50 rounded-lg">
                      <h4 className="font-medium mb-2">Résumé de l'analyse</h4>
                      <p className="text-sm text-muted-foreground">{result.summary}</p>
                    </div>

                    {!result.agentReview && result.schemaComparison && (
                      <SchemaComparisonPanel comparison={result.schemaComparison} hasEvidence={canDisplayRiskScore(result.causalLinks, result.schemaComparison.currentScore)} />
                    )}

                    {!result.agentReview && canDisplayRiskScore(result.causalLinks, result.schemaComparison?.currentScore) && <TreatmentSchemaGenerator
                      hasSchemas={(result.treatmentSchemas?.length || 0) > 0}
                      isGenerating={generatingTreatmentSchemas}
                      onGenerate={runTreatmentSchemaGeneration}
                    />}

                    {!result.agentReview && result.treatmentSchemas && result.treatmentSchemas.length > 0 && (
                      <TreatmentSchemasPanel schemas={result.treatmentSchemas} />
                    )}

                    {!result.agentReview && result.alternatives && result.alternatives.length > 0 && (
                      <AlternativesPanel alternatives={result.alternatives} />
                    )}

                    {result.pairAssessments && result.pairAssessments.length > 0 && (
                      <section className="rounded-xl border bg-card p-4" aria-label="Analyses de liens réalisées par OpenAI">
                        <h4 className="flex items-center gap-2 font-semibold">
                          <Brain className="h-4 w-4 text-primary" />
                          Analyses OpenAI : {result.pairAssessments.length} paire(s) examinée(s)
                        </h4>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Une hypothèse produite par le modèle n'est pas une relation médicale prouvée.
                          Les sources citées et leur pertinence doivent être vérifiées.
                        </p>
                        <div className="mt-3 max-h-[420px] space-y-2 overflow-y-auto">
                          {result.pairAssessments.map(item => (
                            <details key={item.pairHash} className="rounded-lg border px-3 py-2">
                              <summary className="cursor-pointer break-words text-sm font-medium">
                                {item.fromName || 'Premier élément'} ↔ {item.toName || 'Second élément'} · {item.headline || 'Lien non établi'}
                              </summary>
                              <p className="mt-2 whitespace-pre-wrap text-sm">{item.explanation}</p>
                              <p className="mt-2 text-xs text-muted-foreground">Limites : {item.limitations}</p>
                              {item.contextLimitations?.map(note => <p key={note} className="mt-1 text-xs text-muted-foreground">{note}</p>)}
                            </details>
                          ))}
                        </div>
                      </section>
                    )}

                    {/* Liens de causalité */}
                    {result.causalLinks && result.causalLinks.length > 0 && (
                      <div className="space-y-3">
                        <h4 className="font-medium flex items-center gap-2">
                          <Link2 className="h-4 w-4" />
                          Relations bibliographiques et contexte
                        </h4>
                        <div className="space-y-3">
                          {result.causalLinks.map((link, index) => (
                            <CausalLinkCard key={index} link={link} />
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Recherche web */}
                    {result.webResearch && result.webResearch.length > 0 && (
                      <div className="space-y-3">
                        <h4 className="font-medium flex items-center gap-2 text-blue-600 dark:text-blue-400">
                          <BookOpen className="h-4 w-4" />
                          {result.agentReview ? 'Recherche spécialisée · notices, recommandations et littérature médicale' : 'Recherche scientifique · PubMed / Europe PMC'}
                        </h4>
                        <div className="space-y-3">
                          {result.webResearch.map((research, index) => (
                            <div key={index} className="p-3 border rounded-lg bg-muted/30">
                              <p className="text-sm font-medium mb-2">Requête : {research.query.includes('|') ? 'Ancienne recherche non traçable — relancez l’analyse' : research.query}</p>
                              <p className="text-xs text-muted-foreground mb-2">
                                {research.status === 'unavailable' ? 'Source indisponible : aucune conclusion possible.' : research.sources?.length
                                  ? `${research.sources.length} référence(s) récupérée(s). Leur pertinence doit être examinée.`
                                  : research.status === 'empty' ? 'Aucune publication exploitable pour cette requête. Cela ne prouve pas l’absence de lien.'
                                  : 'Aucune référence vérifiable enregistrée. Relancez la recherche.'}
                              </p>
                              {research.findings && research.findings.length > 0 && (
                                <ul className="space-y-1 mb-2">
                                  {research.findings.map((finding, fIndex) => (
                                    <li key={fIndex} className="text-sm text-muted-foreground flex items-start gap-2">
                                      <CheckCircle2 className="h-4 w-4 text-green-500 mt-0.5 flex-shrink-0" />
                                      {finding}
                                    </li>
                                  ))}
                                </ul>
                              )}
                              {research.sources && research.sources.length > 0 && (
                                <div className="flex flex-wrap gap-2">
                                  {research.sources.map((source, sIndex) => (
                                    <a
                                      key={sIndex}
                                      href={source.url}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                                    >
                                      <ExternalLink className="h-3 w-3" />
                                      {source.title.slice(0, 50)}...
                                    </a>
                                  ))}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Avertissements */}
                    {result.warnings && result.warnings.length > 0 && (
                      <div className="space-y-2">
                        <h4 className="font-medium flex items-center gap-2 text-yellow-600 dark:text-yellow-400">
                          <AlertTriangle className="h-4 w-4" />
                          Avertissements
                        </h4>
                        <ul className="space-y-1">
                          {result.warnings.map((warning, index) => (
                            <li key={index} className="text-sm text-muted-foreground flex items-start gap-2">
                              <XCircle className="h-4 w-4 text-yellow-500 mt-0.5 flex-shrink-0" />
                              {warning}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {/* Recommandations */}
                    {result.recommendations && result.recommendations.length > 0 && (
                      <div className="space-y-2">
                        <h4 className="font-medium flex items-center gap-2 text-green-600 dark:text-green-400">
                          <CheckCircle2 className="h-4 w-4" />
                          Recommandations
                        </h4>
                        <ul className="space-y-1">
                          {result.recommendations.map((rec, index) => (
                            <li key={index} className="text-sm text-muted-foreground flex items-start gap-2">
                              <HelpCircle className="h-4 w-4 text-primary mt-0.5 flex-shrink-0" />
                              {rec}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )
              }
            </>
          )}
        </CardContent >
      </Card >
    </div >
  );
};

const getProbabilityBadge = (probability: string) => {
  switch (probability) {
    case 'high':
      return <Badge className="bg-destructive/20 text-destructive border-destructive/30">Forte</Badge>;
    case 'medium':
      return <Badge className="bg-yellow-500/20 text-yellow-700 dark:text-yellow-400 border-yellow-500/30">Moyenne</Badge>;
    case 'low':
      return <Badge className="bg-green-500/20 text-green-700 dark:text-green-400 border-green-500/30">Faible</Badge>;
    default:
      return <Badge variant="secondary">{probability}</Badge>;
  }
};

const getTypeIcon = (type: string) => {
  switch (type) {
    case 'symptom':
      return <Activity className="h-4 w-4 text-blue-500" />;
    case 'pathology':
      return <Stethoscope className="h-4 w-4 text-purple-500" />;
    case 'treatment':
      return <Pill className="h-4 w-4 text-green-500" />;
    case 'medication':
      return <Tablets className="h-4 w-4 text-orange-500" />;
    default:
      return null;
  }
};

const getDangerBadge = (dangerLevel?: CausalLink['dangerLevel']) => {
  switch (dangerLevel) {
    case 'critical':
      return <Badge className="bg-red-600 text-white border-red-700">Critique</Badge>;
    case 'high':
      return <Badge className="bg-orange-500 text-white border-orange-600">Élevé</Badge>;
    case 'moderate':
      return <Badge className="bg-yellow-500/20 text-yellow-800 dark:text-yellow-300 border-yellow-500/30">Modéré</Badge>;
    case 'low':
      return <Badge className="bg-blue-500/20 text-blue-700 dark:text-blue-300 border-blue-500/30">Faible</Badge>;
    default:
      return null;
  }
};

const getInteractionLabel = (interactionType?: CausalLink['interactionType']) => {
  switch (interactionType) {
    case 'drug-drug':
      return 'Interaction médicament-médicament';
    case 'drug-treatment':
      return 'Interaction médicament-traitement';
    case 'pathology-danger':
      return 'Risque lié à la pathologie';
    default:
      return null;
  }
};

const getSymptomFrequencyLabel = (frequency?: CausalLink['symptomFrequency']) => {
  switch (frequency) {
    case 'principal':
      return 'Symptôme cardinal';
    case 'frequent':
      return 'Symptôme fréquent';
    case 'possible':
      return 'Symptôme possible';
    case 'rare':
      return 'Symptôme rare';
    default:
      return null;
  }
};

function SchemaComparisonPanel({ comparison, hasEvidence }: { comparison: SchemaComparison; hasEvidence: boolean }) {
  if (!hasEvidence) return <div role="status" className="rounded-lg border bg-muted/40 p-4 text-sm"><strong>Bénéfice / risque : non évaluable.</strong> Aucune relation documentée ne permet de calculer un indice. L’absence de données ne signifie pas l’absence de risque.</div>;
  const improvement = (comparison.improvementPercent ?? 0) > 0 ? `+${comparison.improvementPercent}%` : `${comparison.improvementPercent}%`;

  return (
    <div className="rounded-lg border bg-card p-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h4 className="font-medium flex items-center gap-2">
            <Activity className="h-4 w-4 text-primary" />
            Indice exploratoire des relations
          </h4>
          <p className="text-sm text-muted-foreground mt-1">{comparison.clinicalSummary} Indice heuristique non validé : ce n’est ni une probabilité ni un score clinique de sécurité.</p>
        </div>
        <Badge className="bg-green-500/20 text-green-700 dark:text-green-300 border-green-500/30">
          {improvement} variation de l’indice
        </Badge>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <ScoreTile label="Actuel" value={`${comparison.currentScore}/100`} tone="muted" />
        <ScoreTile label="Proposé" value={`${comparison.proposedScore}/100`} tone="success" />
        <ScoreTile label="Risques rouges" value={`${comparison.currentStats.redLinks} → ${comparison.proposedStats.redLinks}`} tone="danger" />
        <ScoreTile label="Ratio B/R" value={`${comparison.benefitRiskRatio.current} → ${comparison.benefitRiskRatio.proposed}`} tone="success" />
      </div>

      {comparison.proposedChanges.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-medium">Changements proposés</p>
          <div className="space-y-2">
            {comparison.proposedChanges.slice(0, 4).map((change, index) => (
              <div key={`${change.target}-${index}`} className="rounded-md border bg-muted/30 p-3">
                <div className="flex flex-wrap items-center gap-2 mb-1">
                  <Badge variant="outline">{change.action === 'replace' ? 'Remplacer' : change.action === 'remove' ? 'Retirer' : 'Ajouter'}</Badge>
                  <span className="text-sm font-medium">{change.target}</span>
                  {change.replacement && (
                    <>
                      <ArrowRight className="h-3 w-3 text-muted-foreground" />
                      <span className="text-sm font-medium text-green-700 dark:text-green-300">{change.replacement}</span>
                    </>
                  )}
                  <Badge className="bg-primary/10 text-primary border-primary/20">+{change.improvementScore}</Badge>
                </div>
                <p className="text-sm text-muted-foreground">{change.reason}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function ScoreTile({ label, value, tone }: { label: string; value: string; tone: 'muted' | 'success' | 'danger' }) {
  const toneClass = tone === 'success'
    ? 'border-green-500/30 bg-green-500/10 text-green-700 dark:text-green-300'
    : tone === 'danger'
      ? 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
      : 'border-border bg-muted/30 text-foreground';

  return (
    <div className={`rounded-md border p-3 ${toneClass}`}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-lg font-semibold">{value}</p>
    </div>
  );
}

function AlternativesPanel({ alternatives }: { alternatives: Alternative[] }) {
  return (
    <div className="rounded-lg border bg-card p-4 space-y-3">
      <h4 className="font-medium flex items-center gap-2 text-blue-700 dark:text-blue-300">
        <CheckCircle2 className="h-4 w-4" />
        Alternatives thérapeutiques à examiner
      </h4>
      <div className="grid gap-3 md:grid-cols-2">
        {alternatives.map((alternative, index) => (
          <div key={`${alternative.for}-${index}`} className="rounded-md border bg-muted/30 p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline">{alternative.forType}</Badge>
              <span className="text-sm font-medium">{alternative.for}</span>
            </div>
            <p className="text-sm text-muted-foreground">{alternative.reason}</p>
            <div className="flex flex-wrap gap-2">
              {alternative.suggestions.map((suggestion) => (
                <Badge key={suggestion} className="bg-green-500/20 text-green-700 dark:text-green-300 border-green-500/30">
                  {suggestion}
                </Badge>
              ))}
            </div>
            {alternative.evidence && (
              <p className="text-xs text-muted-foreground border-l-2 pl-2">{alternative.evidence}</p>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function TreatmentSchemaGenerator({
  hasSchemas,
  isGenerating,
  onGenerate,
}: {
  hasSchemas: boolean;
  isGenerating: boolean;
  onGenerate: () => void;
}) {
  return (
    <div className="rounded-lg border bg-card p-4 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
      <div>
        <h4 className="font-medium flex items-center gap-2">
          <Brain className="h-4 w-4 text-primary" />
          Schémas thérapeutiques alternatifs
        </h4>
        <p className="text-sm text-muted-foreground mt-1">
          Génération dédiée après l’analyse initiale avec GPT-5.5 Pro et raisonnement xhigh.
        </p>
      </div>
      <Button onClick={onGenerate} disabled={isGenerating} className="shrink-0">
        {isGenerating ? (
          <>
            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
            Génération...
          </>
        ) : (
          <>
            <Brain className="h-4 w-4 mr-2" />
            {hasSchemas ? 'Régénérer les schémas' : 'Générer les schémas'}
          </>
        )}
      </Button>
    </div>
  );
}

function TreatmentSchemasPanel({ schemas }: { schemas: TreatmentSchema[] }) {
  return (
    <div className="rounded-lg border bg-card p-4 space-y-4">
      <h4 className="font-medium flex items-center gap-2 text-green-700 dark:text-green-300">
        <CheckCircle2 className="h-4 w-4" />
        Schémas alternatifs proposés
      </h4>
      <div className="space-y-4">
        {schemas.map((schema, index) => (
          <div key={`${schema.title}-${index}`} className="rounded-md border bg-muted/30 p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Badge className={
                schema.priority === 'preferred'
                  ? 'bg-green-500/20 text-green-700 dark:text-green-300 border-green-500/30'
                  : schema.priority === 'cautious'
                    ? 'bg-orange-500/20 text-orange-700 dark:text-orange-300 border-orange-500/30'
                    : 'bg-blue-500/20 text-blue-700 dark:text-blue-300 border-blue-500/30'
              }>
                {schema.priority === 'preferred' ? 'Préféré' : schema.priority === 'cautious' ? 'Prudent' : 'Alternative'}
              </Badge>
              <span className="font-medium">{schema.title}</span>
              <Badge variant="outline">Confiance {schema.confidence === 'high' ? 'forte' : schema.confidence === 'medium' ? 'moyenne' : 'faible'}</Badge>
            </div>
            <p className="text-sm text-muted-foreground">{schema.rationale}</p>

            <div className="space-y-2">
              {schema.steps.map((step, stepIndex) => (
                <div key={`${step.target}-${stepIndex}`} className="rounded-md border bg-background p-3">
                  <div className="flex flex-wrap items-center gap-2 mb-1">
                    <Badge variant="outline">
                      {step.action === 'replace' ? 'Remplacer' :
                        step.action === 'remove' ? 'Retirer' :
                          step.action === 'add' ? 'Ajouter' :
                            step.action === 'keep' ? 'Conserver' : 'Surveiller'}
                    </Badge>
                    <span className="text-sm font-medium">{step.target}</span>
                    {step.replacement && (
                      <>
                        <ArrowRight className="h-3 w-3 text-muted-foreground" />
                        <span className="text-sm font-medium text-green-700 dark:text-green-300">{step.replacement}</span>
                      </>
                    )}
                  </div>
                  <p className="text-sm text-muted-foreground">{step.rationale}</p>
                </div>
              ))}
            </div>

            <div className="grid gap-3 md:grid-cols-3">
              <SchemaList title="Bénéfices attendus" items={schema.expectedBenefits} />
              <SchemaList title="Risques résiduels" items={schema.residualRisks} />
              <SchemaList title="Surveillance" items={schema.monitoringPlan} />
            </div>

            {schema.patientWarnings.length > 0 && (
              <div className="rounded-md border border-yellow-500/30 bg-yellow-500/10 p-3">
                <p className="text-sm font-medium text-yellow-800 dark:text-yellow-300 flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4" />
                  Points patient
                </p>
                <ul className="mt-2 space-y-1">
                  {schema.patientWarnings.map((warning) => (
                    <li key={warning} className="text-sm text-muted-foreground">• {warning}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function SchemaList({ title, items }: { title: string; items: string[] }) {
  return (
    <div className="rounded-md border bg-background p-3">
      <p className="text-xs font-medium text-muted-foreground mb-2">{title}</p>
      {items.length > 0 ? (
        <ul className="space-y-1">
          {items.map((item) => (
            <li key={item} className="text-xs text-muted-foreground">• {item}</li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">Non précisé</p>
      )}
    </div>
  );
}

// Composant Carte rétractable pour un lien de causalité
function CausalLinkCard({ link }: { link: CausalLink }) {
  const [isExpanded, setIsExpanded] = useState(false);
  const appropriatenessLabel = getAppropriatenessBadgeLabel(link);

  return (
    <div
      className={`border rounded-lg bg-card transition-all ${link.dangerLevel === 'critical' || link.dangerLevel === 'high' ? 'border-destructive/60 bg-destructive/5' :
        link.dangerLevel === 'moderate' ? 'border-orange-500/50 bg-orange-500/5' :
          isAppropriatenessSuccess(link) ? 'border-green-500/50 bg-green-500/5' :
        isAppropriatenessWarning(link) ? 'border-destructive/50 bg-destructive/5' :
          link.effectType === 'both' ? 'border-orange-500/50 bg-orange-500/5' :
            link.effectType === 'therapeutic' ? 'border-green-500/30' :
              link.effectType === 'adverse' ? 'border-destructive/30' : ''
        }`}
    >
      {/* En-tête cliquable */}
      <div
        onClick={() => setIsExpanded(!isExpanded)}
        className="p-4 flex items-center justify-between cursor-pointer hover:bg-black/5 dark:hover:bg-white/5 rounded-t-lg transition-colors"
      >
        <div className="flex items-center gap-2 flex-wrap flex-1 mr-2">
          <div className="flex items-center gap-1.5 px-2 py-1 bg-muted rounded">
            {getTypeIcon(link.fromType)}
            <span className="text-sm font-medium">{link.from}</span>
          </div>
          <ArrowRight className="h-4 w-4 text-muted-foreground" />
          <div className="flex items-center gap-1.5 px-2 py-1 bg-muted rounded">
            {getTypeIcon(link.toType)}
            <span className="text-sm font-medium">{link.to}</span>
          </div>

          <Badge variant={clinicalDangerLabel(link) ? 'destructive' : 'secondary'}>{clinicalDangerLabel(link) ?? relationPresentation(link).label}</Badge>
          {interactionEffectLabel(link.interactionEffect) && <Badge variant="outline">{interactionEffectLabel(link.interactionEffect)}</Badge>}

          <Badge variant="outline">{link.evidenceSupport === 'direct' ? 'Passage source à vérifier' : 'Contexte, pas de causalité établie'}</Badge>
        </div>

        <Button variant="ghost" size="sm" className="h-8 w-8 p-0 shrink-0">
          {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
        </Button>
      </div>

      {/* Détails dépliables */}
      {isExpanded && (
        <div className="px-4 pb-4 pt-0 space-y-3 animate-in fade-in slide-in-from-top-1 duration-200">
          <div className="h-px bg-border/50 mb-3" />

          <p className="text-sm font-medium text-primary">{link.relationship}</p>
          <p className="text-sm text-muted-foreground">{relationPresentation(link).description}</p>
          {link.contextLimitations?.map(note => <p key={note} className="text-xs text-muted-foreground">{note}</p>)}
          {link.evidenceQuotes?.map((quote,index) => (
            <blockquote key={index} className="border-l-2 pl-3 text-xs">
              <p>{quote.quote}</p>
              {clinicalSourceUrls([quote.url]).length > 0 && <a href={quote.url} target="_blank" rel="noopener noreferrer" className="text-primary underline">Publication citée</a>}
            </blockquote>
          ))}


          {(link.effectType === 'therapeutic' || link.effectType === 'both') && link.therapeuticDetails && (
            <div className="p-3 bg-green-500/10 border border-green-500/20 rounded-md">
              <div className="flex items-center gap-2 text-sm font-medium text-green-700 dark:text-green-400 mb-1">
                <CheckCircle2 className="h-4 w-4" />
                Effet thérapeutique
              </div>
              <p className="text-sm text-muted-foreground">{link.therapeuticDetails}</p>
            </div>
          )}

          {(link.effectType === 'adverse' || link.effectType === 'both') && link.adverseDetails && (
            <div className="p-3 bg-destructive/10 border border-destructive/20 rounded-md">
              <div className="flex items-center gap-2 text-sm font-medium text-destructive mb-1">
                <AlertTriangle className="h-4 w-4" />
                Effet indésirable potentiel
              </div>
              <p className="text-sm text-muted-foreground">{link.adverseDetails}</p>
            </div>
          )}

          {(link.dangerLevel || link.interactionType || link.symptomFrequency) && (
            <div className="grid gap-2 md:grid-cols-3">
              {link.dangerLevel && (
                <div className="rounded-md border bg-muted/30 p-3">
                  <p className="text-xs text-muted-foreground">Niveau de risque</p>
                  <div className="mt-1">{getDangerBadge(link.dangerLevel)}</div>
                </div>
              )}
              {link.interactionType && (
                <div className="rounded-md border bg-muted/30 p-3">
                  <p className="text-xs text-muted-foreground">Type d'interaction</p>
                  <p className="text-sm font-medium mt-1">{getInteractionLabel(link.interactionType)}</p>
                </div>
              )}
              {link.symptomFrequency && (
                <div className="rounded-md border bg-muted/30 p-3">
                  <p className="text-xs text-muted-foreground">Fréquence clinique</p>
                  <p className="text-sm font-medium mt-1">{getSymptomFrequencyLabel(link.symptomFrequency)}</p>
                </div>
              )}
            </div>
          )}

          {!link.effectType && link.evidence && (
            <p className="text-sm text-muted-foreground italic border-l-2 pl-3 border-muted">{link.evidence}</p>
          )}

          {link.effectType && link.evidence && !link.therapeuticDetails && !link.adverseDetails && (
            <p className="text-sm text-muted-foreground italic border-l-2 pl-3 border-muted">{link.evidence}</p>
          )}

          <div className="flex items-center gap-4 text-xs text-muted-foreground pt-2">
            {link.patientCount > 0 && (
              <span>Observé chez {link.patientCount} patient(s)</span>
            )}
            {clinicalSourceUrls(link.webSources).length > 0 && (
              <span className="flex flex-wrap items-center gap-2">
                <Globe className="h-3 w-3" />
                {clinicalSourceUrls(link.webSources).map((url, index) => <a key={url} href={url} target="_blank"
                  rel="noopener noreferrer" className="text-primary underline" title={url}>
                  Source {index + 1} · {new URL(url).hostname}
                </a>)}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}



export default CrossDataAnalyzer;
