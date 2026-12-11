/** Test files carry no design signal for the model stage. */
export function isTestPath(path: string): boolean {
	return (
		/(^|\/)(tests?|testing)\//.test(path) ||
		/(^|\/)(test_[^/]*|[^/]*_test|conftest)\.py$/.test(path)
	);
}
