import { useState } from "react";
import { JobList } from "./JobList";
import { StartForm } from "./StartForm";
import { ThemeToggle } from "./ThemeToggle";
import { TransferList } from "./TransferList";
import { useIndexer } from "./useIndexer";
import { useVisitorJobs } from "./useVisitorJobs";
import { getApiKey, saveApiKey } from "./visitor";

export function App() {
  const { status, jobs, wallets, ranges, isServerUp, version, refresh } =
    useIndexer();
  const [selectedWallet, setSelectedWallet] = useState<string | null>(null);

  const needsApiKey = status?.needsApiKey === true;
  const [apiKey, setApiKey] = useState(getApiKey);
  const isKeyRejected = useVisitorJobs(
    jobs,
    needsApiKey ? apiKey : "",
    refresh,
  );

  const wallet = selectedWallet ?? wallets[0] ?? null;
  const latestBlock = status?.latestBlock ?? null;
  const isConnected = isServerUp === true && status?.rpcConnected === true;

  return (
    <>
      <header className="header">
        <div className="header-inner">
          <h1 className="brand">
            <img src="/logo.svg" alt="" width="30" height="30" />
            BV Indexer
          </h1>
          <div className="header-side">
            {isServerUp !== null && (
              <p className="connection">
                <span className={isConnected ? "dot dot-ok" : "dot dot-bad"} />
                {isConnected ? "Ethereum 연결됨" : "연결 끊김"}
              </p>
            )}
            <ThemeToggle />
          </div>
        </div>
      </header>

      <main>
        <StartForm
          latestBlock={latestBlock}
          latestBlockTime={status?.latestBlockTime ?? null}
          isConnected={isConnected}
          needsApiKey={needsApiKey}
          apiKey={apiKey}
          isKeyRejected={isKeyRejected}
          onApiKeyChange={(key) => {
            setApiKey(key);
            saveApiKey(key);
          }}
          onStarted={async (walletAddress) => {
            await refresh();
            setSelectedWallet(walletAddress);
          }}
        />
        {isServerUp !== null && !isConnected && (
          <p className="banner" role="status">
            {isServerUp
              ? "이더리움에 다시 연결하고 있습니다. 저장된 기록은 그대로 볼 수 있습니다."
              : "서버에 연결할 수 없습니다. 서버가 켜지면 자동으로 다시 연결합니다."}
          </p>
        )}

        <JobList jobs={jobs} onChanged={refresh} />
        <TransferList
          wallets={wallets}
          wallet={wallet}
          ranges={(wallet && ranges[wallet]) || []}
          onWalletChange={setSelectedWallet}
          transferCount={status?.transferCount ?? 0}
          version={version}
          isReady={isServerUp !== null}
        />
      </main>
    </>
  );
}
