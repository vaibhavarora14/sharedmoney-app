import React, { createContext, ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { setGlobalUpgradeTrigger, triggerGlobalUpgrade } from '../utils/upgradeRequired';

interface UpgradeDetails {
  minVersion?: string;
  latestVersion?: string;
  storeUrlIos?: string;
  storeUrlAndroid?: string;
}

interface UpgradeContextValue {
  isUpgradeRequired: boolean;
  upgradeMessage: string | null;
  upgradeDetails: UpgradeDetails | null;
  triggerUpgrade: (message?: string, details?: string) => void;
}

const UpgradeContext = createContext<UpgradeContextValue | null>(null);

// The global trigger lives in utils/upgradeRequired (pure, shared by every
// request path). Re-exported here for existing callers.
export { triggerGlobalUpgrade };

export function UpgradeProvider({ children }: { children: ReactNode }) {
  const [isUpgradeRequired, setIsUpgradeRequired] = useState(false);
  const [upgradeMessage, setUpgradeMessage] = useState<string | null>(null);
  const [upgradeDetails, setUpgradeDetails] = useState<UpgradeDetails | null>(null);

  const triggerUpgrade = useCallback((message?: string, details?: string) => {
    setIsUpgradeRequired(true);
    setUpgradeMessage(message || "Please update your app to continue using SharedMoney.");
    
    if (details) {
      try {
        const parsed = JSON.parse(details);
        setUpgradeDetails(parsed);
      } catch {
        // Invalid JSON, ignore details
      }
    }
  }, []);

  // Register the global trigger when the provider mounts
  useEffect(() => {
    setGlobalUpgradeTrigger(triggerUpgrade);
    return () => {
      setGlobalUpgradeTrigger(null);
    };
  }, [triggerUpgrade]);

  return (
    <UpgradeContext.Provider
      value={{
        isUpgradeRequired,
        upgradeMessage,
        upgradeDetails,
        triggerUpgrade,
      }}
    >
      {children}
    </UpgradeContext.Provider>
  );
}

export function useUpgrade(): UpgradeContextValue {
  const context = useContext(UpgradeContext);
  if (!context) {
    throw new Error('useUpgrade must be used within an UpgradeProvider');
  }
  return context;
}
