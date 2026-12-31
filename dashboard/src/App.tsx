import { useState } from "react";
import { formatNumber } from "./format";
import { JobList } from "./JobList";
import { StartForm } from "./StartForm";
import { TransferList } from "./TransferList";
import { useIndexer } from "./useIndexer";

export function App() {
  const { status, jobs, wallets, isServerUp, version, refresh } = useIndexer();
  const [selectedWallet, setSelectedWallet] = useState<string | null>(null);

  const latestBlock = status?.latestBlock ?? null;
  const isConnected = isServerUp === true && status?.rpcConnected === true;

  return (
    <>
      <header className="header">
        <div className="header-inner">
          <h1>BV Indexer</h1>
          {isServerUp !== null && (
            <p className="connection">
              <span className={isConnected ? "dot dot-ok" : "dot dot-bad"} />
              {isConnected ? "Sepolia 연결됨" : "연결 끊김"}
              {isConnected && latestBlock !== null && (
                <span className="latest-block">
                  최신 블록 {formatNumber(latestBlock)}
                </span>
              )}
            </p>
          )}
        </div>
      </header>

      <main>
        {isServerUp !== null && !isConnected && (
          <p className="banner" role="status">
            {isServerUp
              ? "Sepolia에 다시 연결하고 있습니다. 저장된 기록은 그대로 볼 수 있습니다."
              : "서버에 연결할 수 없습니다. 서버가 켜지면 자동으로 다시 연결합니다."}
          </p>
        )}

        <StartForm
          latestBlock={latestBlock}
          onStarted={async (walletAddress) => {
            await refresh();
            setSelectedWallet(walletAddress);
          }}
        />
        <JobList jobs={jobs} onChanged={refresh} />
        <TransferList
          wallets={wallets}
          wallet={selectedWallet ?? wallets[0] ?? null}
          onWalletChange={setSelectedWallet}
          transferCount={status?.transferCount ?? 0}
          version={version}
          isReady={isServerUp !== null}
        />
      </main>
    </>
  );
}
