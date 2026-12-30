/* Supabase 設定。
   DL 工具共用 guitar-attendance 嗰個 Supabase project（Free plan 已有 2 個 project，
   唔開新嘅）。填返同點名 app 相同嘅 URL 同 publishable key 就得。
   publishable key（sb_publishable_ 開頭）係設計嚟公開放喺網頁嘅，本身冇權限，
   要配合登入同 RLS 先讀到資料；dl_ 資料表對 anon 完全冇權。
   絕對唔好填 secret key（sb_secret_，即舊 service_role）——嗰條係管理員鑰匙。
   留空/未填 = 未設定畫面；加 ?demo=1 可以用假資料試介面。 */
window.APP_CONFIG = {
  supabaseUrl: 'https://odjvfrrghlvakulqabcz.supabase.co',
  supabaseAnonKey: 'sb_publishable_1D-lcv3CFnQ6mmkWAZw83A_ekjzjhKY'
};
