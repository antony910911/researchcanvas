/** 標題正規化：小寫、去除標點與空白，用於跨來源去重 */
export const normTitle = (t: string) => t.toLowerCase().normalize('NFKC').replace(/[^a-z0-9一-鿿]+/g, '');
