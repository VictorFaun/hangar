import { describe, expect, it } from 'vitest';
import { procIpv4, procIpv6 } from '../src/sys';

describe('IP locales desde /proc, sin netlink (D-115)', () => {
  it('fib_trie: solo las direcciones LOCAL, sin loopback', () => {
    const trie = [
      'Main:',
      '  +-- 0.0.0.0/0 3 0 5',
      '     |-- 0.0.0.0',
      '        /0 universe UNICAST',
      '     +-- 127.0.0.0/8 2 0 2',
      '        |-- 127.0.0.1',
      '           /32 host LOCAL',
      '     |-- 203.0.113.0',
      '        /24 link UNICAST',
      '     |-- 203.0.113.192',
      '        /32 host LOCAL',
      'Local:',
      '     |-- 203.0.113.192',
      '        /32 host LOCAL',
    ].join('\n');
    expect(procIpv4(trie)).toEqual(['203.0.113.192']);
  });

  it('if_inet6: solo las globales, en forma corta', () => {
    const text = [
      '00000000000000000000000000000001 01 80 10 80       lo',
      '2a0247800000000000000000000000a1 02 40 00 80     eth0',
      'fe80000000000000021122fffe334455 02 40 20 80     eth0',
    ].join('\n');
    expect(procIpv6(text)).toEqual(['2a02:4780::a1']);
  });
});
