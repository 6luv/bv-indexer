import { mergeConfig } from "vite";
import config from "../vite.config";

// 캐시 폴더를 나눠서, 켜 둔 개발 서버와 서로 영향을 주지 않게 한다.
export default mergeConfig(config, { cacheDir: "node_modules/.vite-e2e" });
