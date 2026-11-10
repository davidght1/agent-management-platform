import { describe, expect, it } from 'vitest';
import { resultWebsiteUrl } from './ResultsPage';

const origin = 'https://offices.example.com';
describe('result website preview boundary', () => {
  it('allows a real external HTTPS website with its route intact', () => {
    expect(resultWebsiteUrl('https://built.example.org/app#/counter', origin)).toBe('https://built.example.org/app#/counter');
  });
  it.each([
    null,
    '/local',
    'http://built.example.org',
    'javascript:alert(1)',
    'data:text/html,hello',
    'https://user:password@built.example.org',
    'https://offices.example.com/office',
    'https://OFFICES.EXAMPLE.COM.:8443/office',
  ])('rejects an unsafe or control-panel frame target: %s', value => {
    expect(resultWebsiteUrl(value, origin)).toBeNull();
  });
});
