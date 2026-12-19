import { describe, expect, it } from 'vitest';
import { parseCommand } from '../src/sim/commands';

describe('parseCommand', () => {
  it('parses a full clearance with callsign', () => {
    const r = parseCommand('dlh4ab L270 A50 S210 ILS26R');
    expect(r.error).toBeNull();
    expect(r.callsign).toBe('DLH4AB');
    expect(r.commands).toEqual([
      { k: 'heading', hdg: 270, turn: 'L' },
      { k: 'altitude', ft: 5000 },
      { k: 'speed', kt: 210 },
      { k: 'ils', rwy: '26R' },
    ]);
  });

  it('works without a callsign (selected aircraft)', () => {
    const r = parseCommand('H090 F120');
    expect(r.callsign).toBeNull();
    expect(r.commands).toEqual([{ k: 'heading', hdg: 90 }, { k: 'fl', fl: 120 }]);
  });

  it('accepts partial callsigns and multi-token commands', () => {
    const r = parseCommand('4AB D ROKIL');
    expect(r.callsign).toBe('4AB');
    expect(r.commands).toEqual([{ k: 'direct', fix: 'ROKIL' }]);
    expect(parseCommand('HOLD DM424 S-').commands).toEqual([{ k: 'hold', fix: 'DM424' }, { k: 'speedResume' }]);
    expect(parseCommand('C26L TWR').commands).toEqual([{ k: 'ils', rwy: '26L' }, { k: 'handoff', to: 'TWR' }]);
    expect(parseCommand('FL080 A5000').error).toBe('Duplicate instruction type');
  });

  it('rejects invalid input', () => {
    expect(parseCommand('H400').error).toMatch(/heading/);
    expect(parseCommand('H000').error).toMatch(/heading/);
    expect(parseCommand('XYZ').error).toMatch(/Unknown/);
    expect(parseCommand('D').error).toMatch(/fix/);
    expect(parseCommand('A5').error).toBeTruthy();
  });
});
