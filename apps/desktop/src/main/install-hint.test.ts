import { describe, expect, it } from 'vitest';
import { hint } from './backend-cli';

describe('install hints follow the machine', () => {
  it('installs the Supabase CLI into ~/.local/bin on Linux without Homebrew, for the CPU', () => {
    const x64 = hint('supabase', { platform: 'linux', arch: 'x64', hasBrew: false });
    expect(x64.command).toContain('supabase_linux_amd64.tar.gz');
    expect(x64.command).toContain('~/.local/bin');
    expect(x64.command).not.toContain('sudo');
    expect(x64.runnable).toBe(true);
    expect(hint('supabase', { platform: 'linux', arch: 'arm64', hasBrew: false }).command).toContain('linux_arm64');
  });
  it('uses Homebrew where it exists, and never offers to run sudo or piped installers', () => {
    expect(hint('supabase', { platform: 'linux', hasBrew: true }).command).toBe('brew install supabase/tap/supabase');
    expect(hint('supabase', { platform: 'darwin', hasBrew: true }).command).toContain('brew');
    expect(hint('docker', { platform: 'linux' }).runnable).toBe(false);
    expect(hint('firebase', { platform: 'linux' }).runnable).toBe(false);
  });
});
