import { useId } from 'react';
import { INITIAL_NODE_OPTIONS, initialNodeLimit } from '@/lib/knowledgeGraph/initialResearch';

export function InitialNodeLimit({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  const id = useId();
  return <div className="space-y-2">
    <label htmlFor={id} className="text-sm font-medium">Nombre maximal de nœuds au lancement</label>
    <select id={id} value={value} onChange={event => onChange(initialNodeLimit(Number(event.target.value)))}
      className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground">
      {INITIAL_NODE_OPTIONS.map(option => <option key={option} value={option}>{option} nœuds{option === 150 ? ' · recommandé' : ''}</option>)}
    </select>
    <p className="text-xs text-muted-foreground">Plafond total, centres inclus. Exploration progressive ; les grands graphes prennent plus de temps et consomment davantage de crédits. Le nombre de résultats dépend des sources disponibles.</p>
  </div>;
}
