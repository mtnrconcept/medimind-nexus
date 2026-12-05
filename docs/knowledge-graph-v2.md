# Graphe de connaissances 3D — modèle sémantique v2

## Comportement

Le radial utilise une scène Three.js en cinq niveaux autour du centre. La vue de secours SVG conserve le même graphe, les mêmes filtres et les mêmes détails. L’interface est dynamique : aucun catalogue néphrotique ni relation médicale de démonstration n’est embarqué dans les composants de production.

Les cinq niveaux et les concepts sans chemin connu sont visibles à l’ouverture ; les filtres permettent de réduire cette sélection. Une vue sauvegardée conserve ses filtres explicites. Le classement est une heuristique de navigation calculée sur les relations présentes : les manifestations et mesures directement identifiées par un prédicat approprié sont classées au niveau 1, les liens cliniques directs au niveau 2, les concepts anatomiques, génétiques, moléculaires et mécanistiques directs ainsi que les chemins de deux liens au niveau 3, les chemins de trois liens au niveau 4 et les chemins plus longs au niveau 5. Les concepts classés dans la famille recherche reliés directement sont placés au niveau 5. Les nœuds isolés ne sont attribués à aucun niveau. Le plus court chemin connu détermine la distance ; des chemins supplémentaires restent visibles. Le classement ne constitue ni une validation clinique ni une mesure de la qualité des preuves.

Maintenir un nœud puis le faire glisser modifie uniquement sa position visuelle en 2D ou 3D ; les relations suivent leurs extrémités. La position et les niveaux affichés sont inclus dans l’état de vue sauvegardé, sans modifier les données ou les preuves. Un changement explicite de centre réinitialise les positions manuelles pour recalculer les cercles. Les anciennes vues sans ces champs restent lisibles.

Les étiquettes principales évitent les recouvrements dans la vue d’ensemble ; la vue 3D ajuste leur visibilité au cadrage. Un nœud reste toujours consultable par sélection et par recherche, même lorsque son étiquette est masquée.

La couleur représente une famille de concepts. Le type biologique ou clinique d’une entité reste indépendant de son rôle visuel : un médicament impliqué dans une interaction reste un médicament. La nature et la direction des relations, leurs preuves et leur distance au centre sont des dimensions séparées.

Familles : anatomie, causes et pathologies, manifestations, traitements, génétique, molécules et immunité, complications, examens et suivi, interactions, recherche et associations, mécanismes, vie quotidienne.

Qualifications : `established`, `association`, `research`, `unverified`. Un poids de proximité ou une ancienne note A/B/C n’attribue jamais une qualification. Sans référence exploitable, le lien reste à vérifier. Une URL retrouvée atteste sa provenance ; elle ne garantit pas à elle seule la validité de la relation scientifique.

## Répartition des responsabilités

| Module | Responsabilité |
| --- | --- |
| `src/components/cde/RadialRingsModal.tsx` | Adaptation des trois points d’entrée existants, dialogue accessible, sauvegarde et chargement privés. |
| `src/components/cde/knowledge-graph/KnowledgeGraphExplorer.tsx` | Recherche, filtres, sélection, chemins, détails et commandes accessibles. Aucun accès réseau. |
| `src/components/cde/knowledge-graph/KnowledgeGraphScene.tsx` | Rendu 3D et secours 2D, zoom, rotation, déplacement et sélection. |
| `src/components/cde/knowledge-graph/useKnowledgeGraphSession.ts` | Génération, enrichissement, observation durable, résultats partiels, reprise et invalidation des réponses périmées. |
| `src/lib/knowledgeGraph/model.ts` | Normalisation, identités, preuves, diagnostics, filtres et parcours de la topologie réelle. |
| `src/lib/knowledgeGraph/layout.ts` | Positions et courbes ; ne crée aucune relation scientifique. |
| `src/lib/knowledgeGraph/researchStream.ts` | Décodage SSE/JSON, assemblage des pages et préservation des métadonnées. |
| `supabase/functions/deep-research-graph/contract.ts` | Validation structurelle des concepts et relations, contrôle de provenance des références et qualification prudente des liens. |
| `supabase/functions/deep-research-graph/handler.ts` | Recherche générale bornée et progression ; réponse JSON ou SSE compatible. |
| `supabase/functions/deep-research-graph/sources.ts` | Notices/résumés PubMed, signalements OpenFDA et états explicites des sources. |

## Invariants

- Le graphe décrit des connaissances générales. Il ne transforme aucun concept en diagnostic, médicament prescrit ou symptôme présent chez un patient.
- Les gènes, variantes, protéines et molécules conservent des genres distincts. Dans le normaliseur frontend, deux noms identiques ne suffisent pas à fusionner deux IDs sans identité canonique commune.
- La fusion canonique frontend exige un identifiant compatible avec le genre. Un ID stable peut être enrichi d’une identité canonique ; deux identités incompatibles restent séparées et signalées.
- Pour les nouveaux concepts générés, le serveur construit une identité applicative `local:<genre>:<nom normalisé>` et regroupe les occurrences de cette même identité. Lorsqu’un concept déjà enregistré devient centre d’une expansion, son identifiant canonique existant est conservé ; la clé locale de rapprochement reste interne. La clé `local:*` n’est pas un identifiant d’ontologie. La génération serveur n’a pas de type dédié aux formulations pharmaceutiques : leur séparation dépend des libellés et identités qui les distinguent.
- Les relations de sens différent, les types différents, les contextes et observations contradictoires sont conservés. La déduplication ne réduit pas une paire de concepts à une seule arête arbitraire.
- La portée d’une relation conserve sa population, son type de preuve, ses limites, sa polarité et ses références.
- Pour les nouvelles pages, le serveur rétrograde les liens dont les seules sources sont des notices bibliographiques ou des signalements FAERS ; ces éléments ne démontrent pas une causalité. Un type d’étude déclaré préclinique reçoit `research` lorsqu’une source au contenu exploitable existe. Les études des anciennes sauvegardes ne sont pas réévaluées à la lecture.
- Les références bibliographiques des anciennes sauvegardes migrent vers les métadonnées des concepts. Cette migration ne fabrique pas de chemin clinique entre eux.
- Le chemin affiché est un chemin de connexion, éventuellement parcouru à rebours d’une flèche ; ce parcours ne constitue pas une inférence causale. Les flèches d’origine restent conservées.
- Les arêtes sans extrémité valide sont diagnostiquées. Une arête reçue avant son nœud reste en attente dans l’assembleur de flux.
- Lire un nœud, un chemin ou une référence ne lance aucune requête IA. Les boutons d’exploration et d’analyse sont les actions explicites d’enrichissement.

## Protocole et limites de couverture

La route `deep-research-graph` conserve `nodes`, `edges`, `source_statuses` et les réponses JSON/SSE. Le schéma ajoute `schema_version: 2`, `knowledge_scope: general`, `research_status`, `limitations` et `exploration`.

Le flux émet les centres, les phases `progress`, les états `sources`, les nœuds validés, les arêtes et l’événement `complete`. Les sources et phases sont disponibles pendant l’analyse. Les nouveaux concepts scientifiques sont émis après validation de leur page complète, afin de ne pas publier de fragments de résultats médicaux.

Une page est bornée à 150 nœuds retournés, centres inclus, et une profondeur maximale de 4 liens depuis ses centres ou les concepts existants servant d’ancrage. Le graphe accumule les pages lors des explorations successives ; cette borne ne limite donc pas sa taille totale ni sa distance cumulée au premier centre. Les états `truncated` et `exhaustive: false` évitent de présenter une page finie comme une liste exhaustive de toute la littérature. Les concepts partagés conservent `parent_pathologies` ; cette appartenance ne crée pas de lien scientifique.

Avant le lancement, le plafond initial est choisi parmi 50, 100, 150 (défaut), 250 et 500 nœuds, centres inclus. La découverte continue affiche ce choix directement ; les autres entrées présentent une étape de configuration avant tout appel IA. Le plan est fini : une à dix pages séquentielles de 50 concepts maximum, à quatre liens de profondeur. Chaque page reçoit les concepts déjà accumulés et le budget restant ; le client impose le plafond total même si le fournisseur le dépasse. La reprise redémarre à la page interrompue sans répéter les pages réussies. Le cœur clinique et les traitements sont explorés en premier, puis les mécanismes et les autres familles selon le plafond choisi. Pour le sujet demandé « syndrome néphrotique », ciclosporine et prednisolone sont des priorités de recherche, jamais des nœuds ou relations préinsérés. Le serveur vérifie ces termes et leur contexte à partir des sources ; les lacunes restent explicites. Une expansion de nœud demande jusqu’à 40 concepts et l’analyse approfondie jusqu’à 80 ; ces actions ultérieures peuvent dépasser le plafond initial. Ces plafonds ne garantissent pas un nombre de résultats : seuls les concepts et relations renvoyés et validés sont affichés. Le mode local respecte le budget de page au lieu du plafond caché de 35, sans vérifier les références externes. Un graphe plus grand prend davantage de temps et de crédits ; aucun mode ne garantit l’exhaustivité.

Le mode Cloud utilise le transport durable existant (`ai-tool-jobs`). Détacher l’observation à la fermeture du composant n’annule pas une tâche serveur acceptée. La reprise conserve les résultats partiels et utilise de nouveaux espaces d’identifiants pour les nouvelles tentatives. Les références du mode local restent non vérifiées, puisque ce modèle ne consulte pas les sources publiques.

## Sauvegardes et compatibilité

### Concepts ajoutés manuellement

Le bouton « Ajouter un nœud » accepte un nom de 1 à 200 caractères et un type explicite. Un concept existant du même genre est réutilisé par son nom ou un alias non ambigu ; un gène et sa protéine restent distincts. L’ajout crée un concept isolé, avec `properties.manual_concept`, sans diagnostic ni relation implicite. Le formulaire ouvre les filtres pour rendre ce concept visible, y compris sans chemin vers le centre.

La recherche automatique fige les autres nœuds, y compris ceux masqués, en groupes successifs de 100. Le graphe est limité à 1 000 cibles pour cette action ; aucune recherche récursive n’est lancée. Le mode serveur `connection_mode: existing` accepte uniquement les relations entre le concept demandé et ces cibles, sans nouveau concept ni relation entre deux autres cibles. Le modèle local reste non vérifié ; un filtre côté client impose également les extrémités attendues. Un nom n’est jamais une preuve et aucun lien n’est créé pour attacher artificiellement un concept.

Une deuxième phase `connection_mode: bridges` explore systématiquement les parcours cliniques complémentaires, même après un résultat direct. Chaque groupe reprend ses cibles initiales et les racines du graphe. Elle autorise jusqu’à 25 concepts par page, sur quatre liens au maximum (trois intermédiaires). Les recherches PubMed combinent le concept ajouté et les huit premières cibles du groupe ; la recherche web reçoit toutes les cibles et doit chercher des ponts entre les sujets. Un chemin peut traverser un traitement déjà présent pour rejoindre une autre cible. Une racine termine le chemin. Cette collecte reste partielle et PubMed utilise les synonymes anglais du vocabulaire médical disponibles pour les concepts recherchés.

Le serveur et le client conservent uniquement les chemins simples complets entre le concept ajouté et une cible du graphe. Les flèches scientifiques gardent leur sens ; la recherche de chemins ignore le sens pour mesurer l’accessibilité, sans inférer une causalité transitive. Les branches isolées et les cycles sans pont sont écartés. Les hypothèses, contradictions et niveaux de preuve sont conservés. Le calcul est borné à 50 000 étapes ; une limite atteinte reste signalée comme partielle. Le client attend la fin de chaque page avant d’afficher un pont, afin de ne pas laisser de branche isolée après une interruption.

« Explorer les liens » sur un concept manuel réutilise ce parcours. Si une ancienne expansion est isolée du centre, les cibles sont limitées aux composantes des racines, pour éviter que ses propres nœuds anatomiques suffisent à déclarer la recherche réussie. Sans pont trouvé, le concept manuel reste isolé avec une limite explicite, sans relation fabriquée. Au maximum deux phases sont exécutées ; les découvertes ne déclenchent pas de récursion.

Une erreur conserve le concept et les groupes déjà reçus. « Réessayer » reprend au groupe interrompu dans la session courante. Les concepts et relations reçus sont inclus dans la sauvegarde habituelle du graphe ; la file des recherches encore à exécuter reste en mémoire et n’est pas une tâche globale persistante. Une recherche sans résultat ne prouve pas l’absence de relation.

Cette extension nécessite la publication de `deep-research-graph` (contrat et handler), puis du frontend. Aucune migration. Les tests couvrent les concepts isolés, les identités, les cibles figées, les relations étrangères et une session navigateur avec une erreur simulée suivie d’une reprise. Les essais utilisent des données synthétiques et n’évaluent pas une génération IA réelle.

Les sauvegardes utilisent toujours `saved_graphs.graph_data` et `view_state`. Les filtres, le centre, le mode de rendu et les métadonnées de recherche sont enregistrés. Les anciennes structures `knowledge_graph`, `nodes/edges` et les noms de champs d’arêtes API/DB sont pris en charge. Les coordonnées manuelles des anciennes dispositions ne remplacent pas la nouvelle disposition sémantique.

Un changement de sujet réinitialise l’identité du document : il ne réutilise pas l’ID du graphe précédemment chargé. Les anciennes réponses réseau ne peuvent pas remplacer le nouveau sujet. La lecture et la sauvegarde restent limitées à l’utilisateur authentifié, avec les politiques RLS déjà présentes.

## Vérification reproductible

```bash
node --import tsx --test --test-concurrency=1 tests/*.test.ts
node node_modules/typescript/bin/tsc -p tsconfig.knowledge-graph.json --pretty false
node node_modules/eslint/bin/eslint.js src/components/cde/knowledge-graph src/lib/knowledgeGraph
npm run build
```

La suite `tests/knowledge-graph-model.test.ts` couvre les identités, les preuves, les contradictions et la topologie ; `tests/knowledge-graph-stream.test.ts` couvre les flux fragmentés, les erreurs, les annulations et la reprise ; `tests/knowledge-graph-research.test.ts` couvre le contrat serveur et la provenance.

Le workflow `knowledge-graph-browser.yml` exécute Chromium avec une fixture synthétique de 50 nœuds et une variante de 230 nœuds. Il bloque les requêtes externes, n’utilise aucun dossier patient et ne sollicite aucun modèle. Il teste les contrôles, les sources, le mobile, le secours WebGL et les états de l’interface. Les captures et le rapport sont publiés dans l’artefact de CI `knowledge-graph-browser`.

Le contrôle TypeScript intégral du projet comporte des erreurs historiques hors de ce périmètre ; le contrôle ciblé du graphe inclut la modale, le hook, les flux, le modèle et les fixtures. Les contrôles CI existants restent applicables.

## Livraison et retour arrière

Aucune migration SQL n’est nécessaire. Lors d’une livraison de production autorisée, déployer la fonction `deep-research-graph` avec ses modules partagés, puis le frontend. Vérifier les statuts des sources et une recherche réelle dans l’environnement autorisé ; les tests de cette refonte utilisent des services simulés et ne valident pas une génération IA réelle.

Le retour arrière consiste à rétablir les versions précédentes de la fonction et du frontend. Les champs historiques des sauvegardes sont conservés. Aucune suppression de données cliniques ou de sauvegardes n’est requise.

Le test `astra-pair-schema.test.ts` est également aligné sur les lots de quatre paires introduits entre-temps dans la branche principale ; les extrémités, les identifiants et l’exclusion du contexte étranger sont vérifiés pour chacune des cellules du lot.

## Fichiers de cette refonte

- `.github/workflows/knowledge-graph-browser.yml`
- `docs/knowledge-graph-v2.md`
- `scripts/check-knowledge-graph-browser.mjs`
- `src/components/cde/AdvancedResearchPanel.tsx`
- `src/components/cde/RadialRingsModal.tsx`
- `src/components/cde/knowledge-graph/KnowledgeGraphExplorer.tsx`
- `src/components/cde/knowledge-graph/KnowledgeGraphScene.tsx`
- `src/components/cde/knowledge-graph/knowledge-graph.css`
- `src/components/cde/knowledge-graph/useKnowledgeGraphSession.ts`
- `src/contexts/AIContext.tsx`
- `src/lib/knowledgeGraph/layout.ts`
- `src/lib/knowledgeGraph/model.ts`
- `src/lib/knowledgeGraph/researchStream.ts`
- `src/pages/ContinuousDiscovery.tsx`
- `src/pages/DiscoveryPlatform.tsx`
- `src/types/graph.ts`
- `src/utils/graphUtils.ts`
- `supabase/functions/_shared/bounded-json.ts`
- `supabase/functions/deep-research-graph/contract.ts`
- `supabase/functions/deep-research-graph/handler.ts`
- `supabase/functions/deep-research-graph/sources.ts`
- `tests/astra-pair-schema.test.ts`
- `tests/browser/knowledge-graph-fixture.ts`
- `tests/browser/knowledge-graph.html`
- `tests/browser/knowledge-graph.tsx`
- `tests/deep-research-sources.test.ts`
- `tests/knowledge-graph-model.test.ts`
- `tests/knowledge-graph-research.test.ts`
- `tests/knowledge-graph-stream.test.ts`
- `tsconfig.knowledge-graph.json`

### Profondeur et navigation 3D — 5 décembre 2026

- En 3D, les cinq niveaux occupent des enveloppes sphériques réparties selon les trois axes ; leur distance au centre conserve le niveau sémantique. La vue 2D garde ses anneaux.
- La caméra en perspective donne naturellement une taille apparente variable selon la profondeur.
- Cliquer sur une sphère ou son étiquette déclenche un rapprochement de 900 ms avec décélération cubique, également sur une sélection répétée. La préférence de réduction des animations est respectée.
- La navigation manuelle interrompt le mouvement. Le bouton Recentrer restitue la vue globale, ajustée à la profondeur et au format de l’écran. Les positions déplacées restent prioritaires.
- Fichiers : `KnowledgeGraphExplorer.tsx`, `KnowledgeGraphScene.tsx`, `semanticLevels.ts`, `camera.ts`, `tests/knowledge-graph-depth.test.ts`.


## Validation du plafond initial — 5 décembre 2026

Validation locale : 665 tests automatisés réussis ; 25 contrôles Chromium réussis sur données synthétiques (aucun appel IA réel, aucune donnée patient), dont choix avant lancement, plafond global sur mobile et reprise à la page interrompue ; TypeScript graphe et continuité IA, ESLint ciblé, Deno check de deep-research-graph et build de production réussis. Le build conserve son avertissement existant de taille de certains bundles. La génération clinique réelle n’a pas été vérifiée pour ce changement.

Fichiers modifiés pour ce correctif :

- `src/pages/ContinuousDiscovery.tsx` : choix du plafond avant le lancement.
- `src/components/cde/RadialRingsModal.tsx` : transmission du plafond et configuration des autres entrées.
- `src/components/cde/knowledge-graph/InitialNodeLimit.tsx` : sélecteur partagé et explication du plafond.
- `src/components/cde/knowledge-graph/useKnowledgeGraphSession.ts` : pages initiales successives et reprise.
- `src/components/cde/knowledge-graph/KnowledgeGraphExplorer.tsx` : cinq niveaux visibles et plafond affiché.
- `src/lib/knowledgeGraph/initialResearch.ts` : plan borné, priorités de recherche et plafond total.
- `src/contexts/AIContext.tsx` : instructions de couverture en mode local.
- `supabase/functions/deep-research-graph/handler.ts` : validation des priorités et instructions de recherche.
- `supabase/functions/deep-research-graph/sources.ts` : requêtes bibliographiques ciblées.
- `tests/knowledge-graph-initial-budget.test.ts` : budgets, priorités, continuité et conservation des arêtes.
- `tests/knowledge-graph-research.test.ts` : priorités validées, sans insertion artificielle de traitement.
- `tests/browser/knowledge-graph.tsx` : session initiale synthétique.
- `scripts/check-knowledge-graph-browser.mjs` : plafond, sélection, reprise et visibilité des niveaux.
- `docs/knowledge-graph-v2.md` : comportement, limites et vérifications.

Ordre de livraison : mettre à jour la fonction Supabase `deep-research-graph`, puis publier le frontend en aperçu Vercel et vérifier le parcours connecté. La fonction est partagée par les déploiements existants. Aucune migration ni modification des droits n’est nécessaire. La nouvelle fonction reste compatible avec les requêtes antérieures. Retour arrière : rétablir les modules serveur précédents et le frontend précédent.

La branche de travail part de la version de l’aperçu existant (PR 63, commit 3d8fdb1), qui comporte déjà les niveaux sémantiques, la caméra 3D et les parcours de connexion manuelle. Ces changements antérieurs ne sont pas fusionnés dans main. La publication de la nouvelle branche a été refusée par le contrôle automatique en attente d’autorisation explicite ; aucune mise à jour serveur ni mise en production n’a été effectuée pour ce correctif.


### Élargissement des pages complémentaires

L’essai réel du premier aperçu a retrouvé prednisolone et ciclosporine dès le premier groupe, avec leurs relations. Il a aussi montré que la deuxième recherche de traitements restait restreinte aux deux mêmes priorités bibliographiques. Le serveur exclut désormais de la liste des priorités de recherche les noms déjà présents, tout en les conservant dans `existing_nodes`. La requête bibliographique peut ainsi couvrir les autres traitements. Une priorité encore absente reste recherchée ; les modes de connexion manuelle gardent leurs restrictions. Les instructions demandent des concepts supplémentaires pertinents et sourcés sans imposer de remplir le plafond. Le nouveau test couvre les deux priorités présentes et une priorité encore absente.
