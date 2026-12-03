
import React, { createContext, useContext, useEffect, useState, ReactNode } from 'react';

import type { RDKitModule } from '@rdkit/rdkit';
import { loadChemistry } from '@/lib/cellgemma/compound';

interface RDKitContextType {
    rdkit: RDKitModule | null;
    isLoading: boolean;
    error: Error | null;
}

const RDKitContext = createContext<RDKitContextType>({
    rdkit: null,
    isLoading: true,
    error: null,
});

export const useRDKit = () => useContext(RDKitContext);

interface RDKitProviderProps {
    children: ReactNode;
}

export function RDKitProvider({ children }: RDKitProviderProps) {
    const [rdkit, setRdkit] = useState<RDKitModule | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState<Error | null>(null);

    useEffect(() => {
        const loadRDKit = async () => {
            try {
                const module = await loadChemistry();
                setRdkit(module);
            } catch (err) {
                console.error('Failed to load RDKit:', err);
                setError(err instanceof Error ? err : new Error('Failed to load RDKit'));
            } finally {
                setIsLoading(false);
            }
        };

        loadRDKit();
    }, []);

    return (
        <RDKitContext.Provider value={{ rdkit, isLoading, error }}>
            {children}
        </RDKitContext.Provider>
    );
}
