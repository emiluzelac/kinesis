import { chromium } from '@playwright/test';

export async function launchBrowser(options = {}) {
  const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH;
  // Desktop executables and Playwright installations use the browser's normal web security.
  if (executablePath || !process.env.CI || process.platform !== 'linux') {
    // KINESIS_GPU=1 uses the machine's graphics card, to time analysis the way a person's own browser runs it.
    const graphics = process.env.KINESIS_GPU ? ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] : ['--enable-unsafe-swiftshader'];
    return chromium.launch({ headless: true, executablePath: executablePath || undefined,
      args: [...graphics, ...(options.args ?? [])] });
  }
  const { default: binary } = await import('@sparticuz/chromium');
  const args = binary.args.filter(flag => flag !== '--disable-web-security');
  return chromium.launch({ headless: true, executablePath: await binary.executablePath(), args: [...args, ...(options.args ?? [])] });
}
