// Configuração do backend Supabase (Boteco do Bairro).
// A publishable key é pública por design: ela sozinha não abre nada,
// quem manda é o login de cada usuário + as regras de acesso (RLS)
// do banco. NUNCA coloque a service_role/secret key aqui.
window.BOTECO_CONFIG = {
    SUPABASE_URL: 'https://qpojkeslszsexylpkxap.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_1sC94Li1GAxTWsZDekLxeA_8FCWza8N'
};
