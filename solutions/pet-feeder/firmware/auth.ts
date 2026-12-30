// 網頁指令的簽章：HalfSipHash-2-4，64 位元金鑰、32 位元結果。
// 和 web/auth.js 的計算方式一致，兩邊用同一個 CONTROL_SECRET。
namespace Auth {
    let v0 = 0
    let v1 = 0
    let v2 = 0
    let v3 = 0

    function rotate(x: number, n: number): number {
        return (x << n) | (x >>> (32 - n))
    }

    function rounds(n: number) {
        for (let i = 0; i < n; i++) {
            v0 = (v0 + v1) | 0
            v1 = rotate(v1, 5) ^ v0
            v0 = rotate(v0, 16)
            v2 = (v2 + v3) | 0
            v3 = rotate(v3, 8) ^ v2
            v0 = (v0 + v3) | 0
            v3 = rotate(v3, 7) ^ v0
            v2 = (v2 + v1) | 0
            v1 = rotate(v1, 13) ^ v2
            v2 = rotate(v2, 16)
        }
    }

    // 從十六進位字串的第 at 個字起，讀出 4 個位元組，低位在前
    function word(hex: string, at: number): number {
        let w = 0
        for (let i = 0; i < 4; i++) {
            const high = "0123456789abcdef".indexOf(hex.charAt(at + i * 2))
            const low = "0123456789abcdef".indexOf(hex.charAt(at + i * 2 + 1))
            w |= (high * 16 + low) << (i * 8)
        }
        return w
    }

    // 回傳「高 16 位元.低 16 位元」，key 是 16 個小寫十六進位字
    export function tag(text: string, key: string): string {
        const k0 = word(key, 0)
        const k1 = word(key, 8)
        v0 = k0
        v1 = k1
        v2 = 0x6c796765 ^ k0
        v3 = 0x74656462 ^ k1
        let m = 0
        for (let i = 0; i < text.length; i++) {
            m |= (text.charCodeAt(i) & 255) << ((i & 3) * 8)
            if ((i & 3) == 3) {
                v3 ^= m
                rounds(2)
                v0 ^= m
                m = 0
            }
        }
        m |= (text.length & 255) << 24
        v3 ^= m
        rounds(2)
        v0 ^= m
        v2 ^= 255
        rounds(4)
        const h = v1 ^ v3
        return ((h >>> 16) & 65535) + "." + (h & 65535)
    }

    // 指令格式是「內容;簽章」。簽章正確時回傳內容，否則回傳空字串
    export function open(line: string): string {
        const at = line.indexOf(";")
        if (CONTROL_SECRET.length != 16 || at < 0) return ""
        const text = line.substr(0, at)
        return tag(text, CONTROL_SECRET) == line.substr(at + 1) ? text : ""
    }
}
