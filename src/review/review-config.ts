/** The `review:` section of the audit configuration, loaded once per review entry point. */
import { loadAuditConfig, loadAuditConfigFile } from "../config/index.ts";
import type { ReviewConfig } from "../contract/review-config.ts";

export async function loadReviewConfig(
	root: string,
	configPath?: string,
): Promise<ReviewConfig | undefined> {
	const config =
		configPath === undefined ? await loadAuditConfig(root) : await loadAuditConfigFile(configPath);
	return config.review;
}
