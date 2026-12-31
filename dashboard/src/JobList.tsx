import { useState } from "react";
import { api, ApiError, type Job, type JobStatus } from "./api";
import {
  formatNumber,
  shortAddress,
  toErrorText,
  toJobErrorText,
} from "./format";

const STATUS: Record<JobStatus, { text: string; badge: string }> = {
  RUNNING: { text: "실행 중", badge: "badge-ok" },
  RETRYING: { text: "다시 연결 중", badge: "badge-warn" },
  STOPPED: { text: "중지됨", badge: "" },
  COMPLETED: { text: "완료", badge: "badge-done" },
  FAILED: { text: "실패", badge: "badge-bad" },
};
const VISIBLE_FINISHED_JOBS = 3;

const isActive = ({ status }: Job) =>
  status === "RUNNING" || status === "RETRYING";

type JobListProps = { jobs: Job[]; onChanged: () => Promise<void> };

export function JobList({ jobs, onChanged }: JobListProps) {
  const [showsAll, setShowsAll] = useState(false);
  const active = jobs.filter(isActive);
  const finished = jobs.filter((job) => !isActive(job));
  const visible = [
    ...active,
    ...(showsAll ? finished : finished.slice(0, VISIBLE_FINISHED_JOBS)),
  ];
  const hiddenCount = jobs.length - visible.length;

  if (jobs.length === 0) return null;

  return (
    <section aria-labelledby="jobs-title">
      <h2 id="jobs-title">작업</h2>
      <div className="panel">
        <ul className="jobs">
          {visible.map((job) => (
            <JobItem key={job.id} job={job} onChanged={onChanged} />
          ))}
        </ul>
        {hiddenCount > 0 && (
          <button
            type="button"
            className="more"
            onClick={() => setShowsAll(true)}
          >
            지난 작업 {hiddenCount}개 더 보기
          </button>
        )}
      </div>
    </section>
  );
}

function JobItem({
  job,
  onChanged,
}: {
  job: Job;
  onChanged: () => Promise<void>;
}) {
  const [isStopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const typeText = job.type === "BACKFILL" ? "과거 수집" : "새 블록 확인";
  const status = STATUS[job.status];

  const stop = async () => {
    setStopping(true);
    setError(null);
    try {
      await api.stopJob(job.id);
    } catch (reason) {
      setStopping(false);
      // 누르는 사이에 이미 끝난 작업은 오류가 아니다.
      if (!(reason instanceof ApiError && reason.code === "JOB_NOT_RUNNING")) {
        setError(toErrorText(reason));
      }
    }
    await onChanged();
  };

  return (
    <li className="job">
      <p className="job-title">
        <strong>{typeText}</strong>
        <span title={job.walletAddress}>{shortAddress(job.walletAddress)}</span>
      </p>
      <div className="job-main">
        <p className="job-detail">
          {job.endBlock !== null
            ? `블록 ${formatNumber(job.startBlock)} ~ ${formatNumber(job.endBlock)}`
            : job.lastProcessedBlock !== null
              ? `블록 ${formatNumber(job.lastProcessedBlock)}까지 읽음`
              : `블록 ${formatNumber(job.startBlock)}부터`}
        </p>
        {job.progressPercent !== null && job.status !== "COMPLETED" && (
          <div className="progress">
            <div
              className="progress-track"
              role="progressbar"
              aria-label={`${typeText} 진행률`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={job.progressPercent}
            >
              <div style={{ width: `${job.progressPercent}%` }} />
            </div>
            <span>{job.progressPercent}%</span>
          </div>
        )}
        {(error ?? job.errorMessage) && (
          <p className="field-error">
            {error ?? toJobErrorText(job.errorMessage!)}
          </p>
        )}
      </div>
      <p className="job-status">
        <span className={`badge ${status.badge}`}>{status.text}</span>
      </p>
      {isActive(job) && (
        <button
          type="button"
          aria-label={`${typeText} 중지`}
          disabled={isStopping}
          onClick={stop}
        >
          {isStopping ? "중지 중" : "중지"}
        </button>
      )}
    </li>
  );
}
