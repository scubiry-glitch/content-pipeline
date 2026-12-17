// 只从服务端环境读取，禁止由请求传入可执行文件路径。
export const storylineIssueModel = () => process.env.STORYLINE_ISSUE_MODEL_DIR?.trim() || undefined;
