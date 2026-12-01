# Diario de Intervenciones (PWA)

PWA estática (HTML/JS) con Supabase (tabla `intervenciones`, bucket privado `fotos-intervenciones`, login email+contraseña).

## Despliegue en Netlify
Importa este repo en Netlify: sin build, publish dir `.` (ya definido en `netlify.toml`).

## Usuarios
En Supabase → Authentication → Users → *Add user* (marca "Auto confirm"). Desactiva el registro público
(Authentication → Sign In / Providers → "Allow new users to sign up") para que solo entren los usuarios que crees.

## Despliegue continuo
Netlify publica automáticamente cada push a `main`.
