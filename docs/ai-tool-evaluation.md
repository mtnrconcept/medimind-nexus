# Évaluation des outils IA de MediCore

Inventaire du code sur la base `213290f`, le 29 novembre 2026. Le modèle demandé par une fonction Edge peut être remplacé par le routeur clinique. Les modèles installés et les tarifs négociés sur les environnements déployés restent à mesurer.

## Comparaisons reproduites

| Parcours et cas synthétique | Avant | Après | Critère vérifié |
| --- | --- | --- | --- |
| Python `POST /research/deep`, JSON vraisemblable avec statut fournisseur `incomplete` | HTTP 200 | HTTP 502 | Une génération tronquée ne compte jamais comme rapport complet. |
| Même route, objet JSON sans `redFlags` | HTTP 200 | HTTP 502 | Une liste explicitement vide est admise. Un champ obligatoire manquant est rejeté. |
| Même route, rapport complet avec résultat et source synthétiques | Rapport renvoyé | Rapport renvoyé | Le résultat, l’incertitude et les sources sont conservés. Le serveur compte les sources effectivement récupérées. |
| Edge `systematic-research`, nouveauté élevée, route critique avec plancher de 65 536 jetons | Deux POST à 65 536 | Un POST à 65 536 | Le texte de la première génération complète est conservé. |
| Même outil, nouveauté élevée avec budget initial de 32 768 | Deux POST | Deux POST | La seconde passe conserve ses 40 000 jetons. Si elle échoue, la première réponse complète reste disponible. |
| Même outil, nouveauté faible | Un POST | Un POST | Aucune seconde génération. |

Les POST ont été comptés à la frontière HTTP du fournisseur avec des réponses synthétiques. Les budgets sont des plafonds de sortie. La latence du fournisseur, les jetons réellement facturés, le coût par résultat acceptable et la précision clinique comparative restent à mesurer pour chaque outil. Les tests vérifient également que les symptômes, les sorties brutes et les corps d’erreur du fournisseur sont absents des journaux du parcours Python testé.

## Mesures à exploiter

Après livraison, le service Python émet un enregistrement JSON `ai_evaluation` par tentative de génération dans `research/deep`, avec le modèle, l’effort de raisonnement, la durée de la requête fournisseur en millisecondes et les compteurs de jetons fournis. Une valeur `null` signifie que la mesure manque. L’issue `schema_valid` indique que le rapport satisfait le contrat de structure. Les issues `incomplete`, `upstream_error` et `invalid_report` permettent de comptabiliser les tentatives rejetées. La qualité clinique demande une évaluation séparée sur des réponses de référence.

Pour comparer deux modèles d’un outil, rejouer le même lot synthétique de référence avec la même version de prompt, les mêmes sources et la même configuration d’outils. Relever la conformité du format, les omissions, les erreurs critiques, la proportion de réponses tronquées et la latence médiane et p95. Diviser **le coût de toutes les tentatives**, y compris celles qui ont échoué, par le nombre de résultats qui passent le contrôle métier. Si aucune sortie ne passe, le candidat est inéligible. Si la consommation ou le tarif manque, laisser le coût indéterminé. Choisir le modèle le moins coûteux seulement parmi ceux qui satisfont aux critères de qualité de l’outil, avec une revue clinique pour les usages médicaux. Comparer séparément les outils externes, le traitement régional, les entrées en cache et les éventuels frais d’écriture. [Tarification OpenAI](https://developers.openai.com/api/docs/pricing) · [Compteurs de cache OpenAI](https://developers.openai.com/api/docs/guides/prompt-caching)

## Inventaire des appels

35 répertoires Edge contiennent un appel explicite au client de génération ou de vectorisation, ou un démarrage de génération injecté. Ce décompte inclut la description de nœud définie dans `neural-kg`, pour laquelle aucun appelant n’a été trouvé. Chaque ligne ci-dessous précise ce qu’il reste à comparer sur un corpus commun avant de modifier le modèle de référence.

| Outils Edge | Sortie ou propriété à vérifier |
| --- | --- |
| `ai-assistant`, `graph-chat` | Réponse contextuelle, prise en compte des risques et de l’historique, conservation des limites de preuve. |
| `symptom-questionnaire` | Question unique, symptômes précédents préservés, schéma JSON exact et arrêt approprié. |
| `pathology-analyzer`, `deep-research` | Hypothèses reliées aux symptômes et aux sources, omissions d’alertes, incertitude explicite. |
| `patient-health-synthesis` | Synthèse du bon dossier, alertes, séparation des données manquantes, reprise du même travail. Un modèle est imposé au démarrage de ce parcours. |
| `cross-data-analyzer`, `cde-analyze`, `cde-systematic-analyze` | Couverture des paires et identifiants, distinction entre collecte de preuves et revue finale, budget de reprise et absence de double création. |
| `analyze-kg-links`, `analyze-user-links`, `causal-reasoning`, `radial-rings-engine` | Nœuds et liens attendus, direction, contradictions et distinction entre corrélation et causalité. |
| `detect-side-effects` | Effets rapportés et citations correspondantes, omissions et signaux sans preuve. |
| `deep-research-graph`, `live-research`, `targeted-research` | Provenance vérifiable, références inexistantes, cohérence entre le flux et le résultat final. |
| `focused-research` | Évaluer séparément la traduction pour la recherche et la synthèse. Vérifier les négations, l’identité des termes et le rappel documentaire. |
| `systematic-research`, `scientific-analysis` | Revue structurée, limites des données, couverture des sources et comptage des requêtes. La décision de seconde passe du premier outil est testée ci-dessus. |
| `discovery-engine`, `discovery-platform`, `discovery-search` | Format de sortie, traçabilité des assertions et signalement de l’absence de preuve. |
| `hypothesis-generator`, `hypothesis-processor`, `validate-hypothesis`, `adversarial-reviewer` | Séparer hypothèse, contre-argument et preuve. Vérifier les citations, les reprises et la correspondance des identifiants du normaliseur partagé. |
| `lbd-contradiction-detector`, `lbd-expand-node` | Exactitude des identifiants, contradictions et liens justifiés. |
| `document-analyzer`, `knowledge-extractor`, `medical-scraper` | Fidélité au document, négations, unités, identifiants et provenance. Distinguer l’extraction littérale de l’interprétation. |
| `generate-molecule` | Respect du format de chaîne demandé et concordance entre modèle affiché et modèle réellement appelé. |
| `generate-embeddings`, `neural-kg` | Vecteurs OpenAI de 1 536 et 384 dimensions respectivement. Vérifier ordre, dimensions et correspondance si un résultat manque. |

| Autre parcours | Technologie et mesure spécifique |
| --- | --- |
| Edge `embed-data` | MiniLM via Transformers.js. Mesurer le rappel à k voisins, la durée de chargement et les dimensions avant tout changement d’index. |
| Edge `translate`, `translate-database` | Google Translate. Mesurer conservation des négations, nombres et unités, et distinguer une traduction réussie du texte d’origine renvoyé en repli. |
| Python `/research/deep` | OpenAI Responses. Le parcours utilise son propre routeur. Les instructions fixes contiennent « red flags », ce qui suffit à déclencher la route critique sur la fixture. Comparer la qualité avant d’en modifier le classement. |
| Python `/extract/{entities,batch,relations,full}` | spaCy scientifique ou modèle disponible. Évaluer entités, positions, rappel et précision des relations par langue. |
| Python `/embed/{/,similarity,batch-similarity}` | Sentence Transformers MiniLM. Comparer le classement de voisins connus et la compatibilité des vecteurs existants. |
| Python `/neural-kg/{cluster,path,centrality}` | Clustering scikit-learn et calculs NetworkX. Mesurer stabilité des groupes et exactitude des chemins, sans tarif de génération. |

L’import `streamAI` de `continuous-discovery-pipeline` ne correspond à aucun appel de génération dans ce fichier. Les orchestrateurs et la surveillance de travaux peuvent déléguer à un outil déjà recensé. Les tests métier individuels et les mesures du fournisseur restent ouverts même lorsqu’un test de transport existe.

## Reproduire les deux parcours

Depuis la racine du dépôt, avec les dépendances Node et les dépendances Python de la route de recherche installées, exécuter les tests suivants. Les fournisseurs et la base sont simulés.

```sh
node --import tsx --test tests/systematic-research-budget.test.ts
PYTHONPATH=python-nlp-service python -m unittest discover -s python-nlp-service/tests -v
```

## Analyse croisée · varicelle et citations sur le zona

Le cas isolé du 29 novembre 2026 associe syndrome néphrotique, varicelle, cyclosporine, prednisone et acyclovir. Les dix recherches bibliographiques initiales ont rapporté 29 références, dont 28 PMID distincts. L’inventaire ci-dessus reste applicable à cette modification du validateur.

| Étape | Mesure ou simulation | Résultat |
| --- | --- | --- |
| Analyse IA déployée, avant correction | Appel réel déjà effectué | Dix paires créées, zéro paire et zéro direction validées avant l’erreur de crédit à 11,16 s. La revue finale n’a pas démarré. Le travail annonçait `gpt-6-astra` pour la revue, alors que le dépôt désigne `gpt-5.6-sol` pour les nouveaux travaux. |
| Recherche varicelle × prednisone, limite de trois articles | Appel réel au service public PubMed depuis la branche corrigée, 6,492 s | Deux titres sur Ramsay Hunt écartés (PMID 11459884 et 17373867). Seul le PMID 27662570, revue générale sur les vascularites, reste candidat à la lecture. Sa récupération ne valide aucune direction. |
| Sources bibliographiques, liens et directions | Réponses synthétiques reproduites avant et après correction | Avant correction, deux directions et des liens pouvaient citer un titre sur Ramsay Hunt comme preuve directe. Le validateur écarte les URL hors sujet pour la paire et conserve les deux évaluations. Europe PMC prend le relais si PubMed ne fournit plus de candidat. Un titre comparatif reste admissible à l’examen. |
| Revue de propositions sur la varicelle | Simulation locale des dix paires et vingt directions | L’ébauche et la revue finale rejettent une option étayée uniquement par un titre sur le zona. Avec un dossier de preuves vide, le parcours conserve les incertitudes et termine sa revue simulée. |

La vérification porte sur les conflits explicites de sujet dans les titres et les extraits disponibles. Les articles de titre général, les études comparatives et la pertinence de chaque passage nécessitent encore une lecture clinique. Les options sans mention explicite de la maladie et les résumés libres restent à vérifier. [CDC, varicelle et réactivation du VZV](https://www.cdc.gov/chickenpox/hcp/clinical-overview/index.html) · [NINDS, syndrome de Ramsay Hunt](https://www.ninds.nih.gov/health-information/disorders/herpes-zoster-oticus)

Erreur du service lors du test IA initial : « Analyse en pause : le crédit du service OpenAI est épuisé. Rétablissez le crédit, puis reprenez l’analyse. Les résultats acquis sont conservés. » Les jetons, le taux de troncature, la latence d’une revue réussie et le coût par résultat clinique acceptable restent indéterminés. Aucun nouvel appel payant pour cette vérification. À la reprise, vérifier la version de revue déployée, les dix paires, vingt directions, les passages cités et les compteurs du fournisseur.

**Fichiers de cette correction.** Dans `supabase/functions/cross-data-analyzer/` : `citation-scope.ts`, `pubmed-research.ts`, `relation-contract.ts`, `agent-contract.ts` et `index.ts`. Tests : `tests/cross-research.test.ts`, `tests/astra-cross-agent.test.ts` et `tests/clinical-relation-semantics.test.ts`. Les observations sont consignées dans `docs/ai-tool-evaluation.md`.
