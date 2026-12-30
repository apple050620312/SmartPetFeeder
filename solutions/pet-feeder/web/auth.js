// 替指令加上簽章，餵食器用相同金鑰驗證。和 firmware/auth.ts 的計算方式一致（HalfSipHash-2-4）。
export function tag(text, key) {
    const k = Uint8Array.from(key.match(/../g), h => parseInt(h, 16)), view = new DataView(k.buffer);
    const k0 = view.getInt32(0, true), k1 = view.getInt32(4, true), rotate = (x, n) => (x << n) | (x >>> (32 - n));
    let v0 = k0, v1 = k1, v2 = 0x6c796765 ^ k0, v3 = 0x74656462 ^ k1;
    const rounds = n => {
        while (n--) {
            v0 = (v0 + v1) | 0; v1 = rotate(v1, 5) ^ v0; v0 = rotate(v0, 16);
            v2 = (v2 + v3) | 0; v3 = rotate(v3, 8) ^ v2;
            v0 = (v0 + v3) | 0; v3 = rotate(v3, 7) ^ v0;
            v2 = (v2 + v1) | 0; v1 = rotate(v1, 13) ^ v2; v2 = rotate(v2, 16);
        }
    };
    const absorb = m => { v3 ^= m; rounds(2); v0 ^= m; };
    const bytes = new TextEncoder().encode(text), full = bytes.length & ~3;
    for (let i = 0; i < full; i += 4) absorb(bytes[i] | bytes[i + 1] << 8 | bytes[i + 2] << 16 | bytes[i + 3] << 24);
    let last = bytes.length << 24;
    for (let i = full; i < bytes.length; i++) last |= bytes[i] << ((i - full) * 8);
    absorb(last);
    v2 ^= 255; rounds(4);
    const h = v1 ^ v3;
    return `${h >>> 16}.${h & 65535}`;
}

export function seal(text, key) {
    if (!/^[0-9a-f]{16}$/.test(key ?? '')) throw new Error('CONTROL_SECRET 要是 16 個小寫十六進位字');
    return `${text};${tag(text, key)}`;
}
