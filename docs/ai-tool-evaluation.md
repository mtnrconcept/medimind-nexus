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

### Recherche des articles pertinents parmi les trois premiers résultats

La requête large varicelle × prednisone avait renvoyé deux articles sur Ramsay Hunt et une revue générale. Le filtrage introduit dans `4619140` conservait uniquement la revue générale. Pour les paires comprenant la varicelle et un médicament, la nouvelle recherche PubMed cible la maladie dans le titre et la substance dans le titre ou le résumé. Elle examine jusqu’à huit références et privilégie celles où les deux concepts sont repérables dans les métadonnées récupérées. L’ordre du fournisseur départage les articles du même groupe. Europe PMC utilise ses propres champs de titre et de résumé. Une recherche Europe PMC réussie mais vide après filtrage ouvre une seule recherche plus large. Un échec du service interrompt ce repli. Le classement désigne des candidats à la lecture clinique.

Tests réels sur les API bibliographiques publiques, le 29 novembre 2026, pour le cas synthétique sans dossier patient. Chaque ligne correspond à un appel de recherche et un appel de récupération des notices, avec trois articles renvoyés par l’outil. Les durées portent sur une exécution par paire.

| Paire avec la varicelle | PMID dans l’ordre renvoyé | Durée | Contrôle de pertinence |
| --- | --- | ---: | --- |
| Prednisone | 38992583, 8337020, 14212473 | 4,180 s | Le premier cas décrit explicitement un syndrome néphrotique et une prise de prednisone. Le deuxième est l’étude pédiatrique témoin, absente du lot initial. Elle compare l’exposition aux corticoïdes et exprime des doses en équivalent prednisone. Le troisième n’a fourni aucun résumé permettant de vérifier une exposition. |
| Cyclosporine | 32118671, 10428286, 22340704 | 0,928 s | Le premier article décrit un collyre dans une complication oculaire. Le deuxième concerne plusieurs traitements en transplantation. Le troisième traite d’une atteinte neurologique à VZV. Une extrapolation à un effet systémique propre à la cyclosporine sur la varicelle demanderait d’autres preuves. |
| Acyclovir | 37907245, 21486500, 26077272 | 1,451 s | Une revue sur la varicelle néonatale et deux revues systématiques sont remontées. Population, administration et délai de traitement restent à comparer à chaque affirmation. |

Le contrôle de rang sur l’étude pédiatrique passe de 0/1 à 1/1 dans les trois premiers résultats. Cette mesure ponctuelle ne renseigne pas le rappel sur l’ensemble de la littérature. Le validateur d’extraits vérifie aussi le résumé pour éviter qu’une citation coupée transforme une équivalence de dose en exposition documentée. Les tests de l’agent couvrent le rejet d’un lien justifié uniquement par cette équivalence et la conservation d’un autre lien sourcé dans la même direction. La recherche web hébergée de l’agent suit un parcours distinct du connecteur PubMed. Son résultat clinique, sa latence, les jetons et le coût par résultat acceptable restent à mesurer lors de la reprise autorisée du travail IA.

**Repli documentaire.** Avec une panne PubMed simulée (HTTP 503) et un appel réel à Europe PMC, la requête large de départ plaçait deux articles sur la vaccination dans les trois premiers résultats. La requête ciblée a replacé le cas PMID 38992583 au premier rang. Le contrôle a écarté le PMID 35746639, consacré au virus simien. La dernière mesure a pris 6,839 s pour un seul appel externe. Les deux autres résultats portent sur des atteintes à VZV et leur applicabilité à la varicelle primaire reste à établir. Une tentative précédente a atteint le délai et remonté exactement `Source timeout` sans relance automatique.

Fichiers de cet ajout : `supabase/functions/cross-data-analyzer/{pubmed-research,citation-scope,relation-contract,agent-contract}.ts`, `tests/{cross-research,clinical-relation-semantics,astra-cross-agent}.test.ts` et le présent bilan. Aucun changement de schéma ou de modèle. [Cas publié](https://pubmed.ncbi.nlm.nih.gov/38992583/) · [Étude pédiatrique](https://pubmed.ncbi.nlm.nih.gov/8337020/)

### Trace du fournisseur et niveau de preuve

Le parcours d’agent OpenAI reçoit les URL et les titres renvoyés par `web_search`, sans extrait verbatim permettant au serveur de comparer automatiquement l’affirmation au passage source. Avant correction, un lien déclaré `direct` par le modèle restait `direct` dès que l’URL figurait dans cette trace. Ce statut alimentait le choix du lien principal et le compteur de paires non incertaines, alors que le code affichait déjà que l’interprétation restait à vérifier.

Le test synthétique réutilise une paire hypertension–propranolol, une URL réglementaire effectivement présente dans la trace, un contexte concordant et une sortie au bon format. Avant correction, la sortie était classée directe. Après correction, la relation sourcée reste disponible, son URL est conservée, mais son support devient contextuel, son libellé devient prudent et la limitation précise que le passage n’a pas été contrôlé. La narration de l’agent reste visible avec cet avertissement afin de ne pas supprimer les mécanismes à examiner lors de la revue clinique. La paire est comptée parmi les paires incertaines. Le chemin bibliographique distinct qui vérifie un extrait exact dans le résumé peut toujours produire un support direct.

Cette comparaison est entièrement simulée à la frontière du fournisseur. Elle ne consomme aucun jeton et ne mesure ni latence ni tarif. Le modèle de référence, les deux étapes de revue clinique, le format JSON et le nombre de générations restent inchangés. Pour mesurer le coût par résultat acceptable de ce parcours, il faut encore une exécution réussie du service déployé avec les compteurs de jetons et une revue clinique des vingt directions.

### Limite de preuve dans la revue thérapeutique

Après le durcissement des liens, la même limite subsistait dans les options thérapeutiques : une URL présente dans la trace native pouvait être affichée sous l’intitulé « Sources citées » sans rappeler au lecteur que le serveur ne possède aucun passage vérifié. Un cas synthétique conforme au schéma, avec une source médicale autorisée, deux étapes cohérentes et une option conditionnelle, reproduit ce défaut sans appel fournisseur.

Le parseur ajoute désormais à chaque option la vérification des passages de toutes les sources avant toute décision clinique, indépendamment du texte produit par le modèle. L’interface les nomme « Sources tracées · passages à vérifier ». Les consignes des revues provisoire et finale interdisent de présenter la seule trace URL/titre comme un passage contrôlé. Les options, leurs étapes, les URL et la validation obligatoire du prescripteur restent conservées.

Ce contrôle est une simulation locale du contrat de sortie. Format, omissions de l’avertissement et erreur critique de surclassement de la preuve sont testés. Il n’y a ni réponse tronquée, ni appel payant, ni jeton réel, ni mesure de latence fournisseur ou de coût. Le modèle de référence reste inchangé faute de comparaison clinique justifiant une migration.

## Extraction Python · négations et direction des relations

Les routes Python `/extract/relations` et `/extract/full` utilisaient deux heuristiques différentes. La première cherchait un mot dans toute la phrase : « Prednisone does not treat chickenpox » produisait donc une relation affirmative `Prednisone TREATS chickenpox`. Elle omettait aussi la voix passive lorsque la maladie précédait le médicament. La seconde pouvait produire une direction différente avec un niveau de confiance différent. Enfin, l’import direct et inutilisé de spaCy empêchait le module de routes de se charger dans un environnement où la dépendance facultative était absente, avant même le retour HTTP 503 prévu pour un modèle non chargé.

Le cas synthétique couvre désormais les formes suivantes, sans dossier patient et avec des entités NER injectées :

| Entrée | Avant | Après | Contrôle |
| --- | --- | --- | --- |
| `Prednisone does not treat chickenpox.` | `Prednisone TREATS chickenpox` | Aucune relation affirmative | Négation anglaise ; erreur clinique critique écartée. |
| `Chickenpox is treated with acyclovir.` | Relation omise | `acyclovir TREATS Chickenpox` | Voix passive et direction médicament → maladie. |
| `La prednisone ne traite pas la varicelle; l'acyclovir traite la varicelle.` | Relation positive française omise | Uniquement `acyclovir TREATS varicelle` | Négation, séparation des propositions et rappel français. |
| `La cyclosporine traite le syndrome néphrotique. L'acyclovir traite la varicelle.` | Relations dépendantes de deux implémentations divergentes | Deux relations explicites identiques dans `/relations` et `/full` | Cas de référence, format et absence de relations croisées. |
| `Acyclovir treats shingles; prednisone does not treat chickenpox.` | La négation pouvait devenir `prednisone TREATS chickenpox` | Uniquement `Acyclovir TREATS shingles` | La proposition sur le zona n’est pas empruntée à la varicelle. |

Une fonction commune exige maintenant un indicateur explicite entre les deux entités, dans la même proposition, et rejette sa portée négative. Les accents français sont normalisés pour la comparaison. Pour `TREATS`, le médicament reste le sujet et la maladie l’objet, quel que soit leur ordre dans la phrase. Les autres prédicats conservent l’ordre documentaire ; ce correctif ne prétend donc pas résoudre toute la coréférence ou la portée syntaxique biomédicale.

Cinq tests asynchrones passent et vérifient les deux formats. Un micro-benchmark local de 5 000 passages sur le cas de référence mesure 0,0257 ms de médiane et 0,0275 ms au p95 pour cette seule couche déterministe. Ce sont des mesures réelles sur une fixture synthétique, hors chargement et inférence NER. Il n’y a aucun appel IA, aucun jeton, aucune réponse tronquée et aucun tarif fournisseur ; le coût externe de cette couche est donc nul, tandis que le coût d’infrastructure du service reste non mesuré. Le modèle de référence n’est pas modifié.

Le rappel et la précision du modèle NER réel, ses offsets en français et la latence de bout en bout restent à évaluer dans l’image Python complète. Dans l’environnement local minimal, la suite Python historique ne peut pas importer la route de recherche avec l’erreur exacte `ModuleNotFoundError: No module named 'Bio'`; les tests de relation et la compilation Python ne dépendentent pas de Biopython et réussissent séparément.

### Compatibilité du modèle NER chargé

La documentation scispaCy distingue les modèles génériques `en_core_sci_*`, qui détectent des mentions biomédicales sans types spécialisés, du modèle `en_ner_bc5cdr_md`, qui fournit notamment `CHEMICAL` et `DISEASE`. Or le service charge par défaut `en_core_sci_lg`, tandis que son extracteur de relations exige précisément ces deux catégories. Une fixture reproduisant les étiquettes génériques `ENTITY` renvoyait auparavant HTTP 200 et une liste vide pour « Acyclovir treats chickenpox », résultat impossible à distinguer d’une absence documentaire de relation. [Documentation officielle scispaCy](https://allenai.github.io/scispacy/)

Les routes `/extract/relations` et `/extract/full` contrôlent maintenant les capacités annoncées par le composant NER. Un modèle incapable de typer médicament et maladie renvoie HTTP 503 avec l’erreur stable `The loaded NLP model does not provide the CHEMICAL and DISEASE labels required for clinical relation extraction`. Les endpoints racine et `/health` publient séparément `relation_extraction_ready`, sans déclarer indisponibles les autres usages du service. Les extractions d’entités restent accessibles avec leur type générique réel ; elles ne sont pas artificiellement reclassées.

Le test synthétique passe de « format valide mais omission silencieuse » à « indisponibilité explicite ». Il rejoint les cinq contrôles sémantiques précédents, soit six tests ciblés réussis. Il ne consomme aucun jeton, ne déclenche aucune inférence distante et ne mesure ni temps de chargement, ni rappel réel, ni coût d’infrastructure. Le modèle `en_core_sci_lg` reste la référence : le dépôt ne bascule pas automatiquement vers un modèle spécialisé sans comparaison réelle des entités génériques, médicaments, maladies, gènes, offsets, latence et mémoire sur un corpus commun.

## Similarité Python · cohérence unitaire et par lot

`/embed/similarity` calculait un cosinus normalisé, tandis que `/embed/batch-similarity` classait les candidats par produit scalaire brut. Sur la fixture `query=[1,0]`, `aligned=[1,0]` et `large-but-less-aligned=[10,10]`, la route unitaire plaçait correctement `aligned` en premier, mais la route par lot préférait le second vecteur uniquement à cause de sa norme dix fois plus grande. Le score brut atteignait 10, hors du domaine attendu d’un cosinus.

Les deux routes utilisent maintenant la même matrice cosinus. Les normes nulles produisent un score fini de zéro, les scores sont bornés entre -1 et 1, les égalités conservent l’ordre d’entrée et les lots incluent l’index original du candidat. Les dimensions incompatibles et valeurs non finies du modèle deviennent des erreurs amont HTTP 502. Les requêtes vides, chaînes blanches et `top_k` non positif échouent en HTTP 400 avant le chargement de MiniLM.

| Contrôle synthétique | Avant | Après |
| --- | --- | --- |
| Candidat parfaitement aligné contre grand vecteur moins aligné | Ordres différents ; score brut jusqu’à 10 | Même ordre dans les deux routes ; scores cosinus 1 et ≈0,707. |
| Vecteur candidat nul | Division potentielle par zéro dans la route unitaire | Score 0 fini, derrière la correspondance réelle. |
| Deux scores égaux | L’inversion du tri pouvait inverser les égalités | Ordre d’entrée stable. |
| Lot vide ou `top_k=0` | Chargement du modèle puis erreur non contractuelle | HTTP 400 avant chargement. |
| Dimensions incohérentes | Erreur NumPy interne | HTTP 502 explicite. |

Cinq tests de similarité et six tests de relations passent ensemble. Sur 5 000 calculs réels avec des vecteurs synthétiques (5 requêtes, 100 candidats, 384 dimensions), la couche cosinus mesure 0,0489 ms de médiane et 0,0804 ms au p95 local. Cette mesure exclut le chargement et l’inférence MiniLM. Aucun modèle distant, jeton, plafond de sortie ou réponse tronquée n’intervient ; le coût fournisseur est nul, tandis que le coût CPU/mémoire de l’inférence complète reste à mesurer. `all-MiniLM-L6-v2` reste inchangé. Le rappel à k, la compatibilité avec les vecteurs indexés et la latence de bout en bout sur le modèle réel restent ouverts.
