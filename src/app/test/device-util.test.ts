import {
  clientPlatform,
  declaredDevice,
  describeDevice,
} from '../utils/device.util';

const req = (headers: Record<string, string>) => ({
  get: (name: string) => headers[name.toLowerCase()],
});

describe('device util', () => {
  it('labels desktop browsers', () => {
    expect(
      describeDevice(
        req({
          'user-agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        })
      )
    ).toBe('Chrome on Windows');
    expect(
      describeDevice(
        req({
          'user-agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0',
        })
      )
    ).toBe('Edge on Windows');
    expect(
      describeDevice(
        req({
          'user-agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
        })
      )
    ).toBe('Safari on macOS');
  });

  it('uses the phone model on Android', () => {
    expect(
      describeDevice(
        req({
          'user-agent':
            'Mozilla/5.0 (Linux; Android 14; Pixel 7 Build/UP1A.231005.007) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
        })
      )
    ).toBe('Pixel 7 · Chrome');
  });

  it('labels iPhones and returns nothing without a user agent', () => {
    expect(
      describeDevice(
        req({
          'user-agent':
            'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
        })
      )
    ).toBe('Safari on iOS');
    expect(describeDevice(req({}))).toBeUndefined();
  });

  it('uses the name a native app declares, URL-decoded and cleaned', () => {
    expect(
      describeDevice(
        req({ 'x-client-platform': 'android', 'x-client-device': 'Galaxy%20S25%20Ultra' })
      )
    ).toBe('Galaxy S25 Ultra');
    expect(
      declaredDevice(
        req({ 'x-client-platform': 'ios', 'x-client-device': encodeURIComponent('موبايل   سليمان ') })
      )
    ).toBe('موبايل سليمان');
  });

  it('does not believe a browser that sends the header, nor a malformed or huge one', () => {
    expect(declaredDevice(req({ 'x-client-device': 'Evil' }))).toBeUndefined();
    expect(
      declaredDevice(req({ 'x-client-platform': 'android', 'x-client-device': '%E0%A4%A' }))
    ).toBeUndefined();
    expect(
      declaredDevice(req({ 'x-client-platform': 'android', 'x-client-device': 'a'.repeat(401) }))
    ).toBeUndefined();
    expect(
      declaredDevice(req({ 'x-client-platform': 'android', 'x-client-device': '%20%20' }))
    ).toBeUndefined();
    expect(
      declaredDevice(req({ 'x-client-platform': 'android', 'x-client-device': 'a'.repeat(100) }))!.length
    ).toBe(60);
  });

  it('names an Android app by its phone alone, not by its WebView engine', () => {
    const ua =
      'Mozilla/5.0 (Linux; Android 16; SM-S938B Build/BP2A) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
    expect(describeDevice(req({ 'user-agent': ua, 'x-client-platform': 'android' }))).toBe('SM-S938B');
    expect(describeDevice(req({ 'user-agent': ua }))).toBe('SM-S938B · Chrome');
  });

  it('reads the platform header and defaults to web', () => {
    expect(clientPlatform(req({ 'x-client-platform': 'ios' }))).toBe('ios');
    expect(clientPlatform(req({ 'x-client-platform': 'android' }))).toBe('android');
    expect(clientPlatform(req({ 'x-client-platform': 'plan9' }))).toBe('web');
    expect(clientPlatform(req({}))).toBe('web');
  });

  it('never lets a declared name start with a dollar sign (it is text, not an expression)', () => {
    expect(
      declaredDevice(req({ 'x-client-platform': 'android', 'x-client-device': encodeURIComponent('$$ROOT.password') }))
    ).toBe('ROOT.password');
    expect(
      declaredDevice(req({ 'x-client-platform': 'android', 'x-client-device': encodeURIComponent('$$$') }))
    ).toBeUndefined();
  });
});
