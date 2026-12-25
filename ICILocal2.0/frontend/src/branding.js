const branding = import.meta.env.BASE_URL + 'branding/';

// Official artwork from the ICI Brand Manual (September 2021), cropped to its edges and otherwise untouched.
export const logoUrl = branding + 'ici-logo.png';                 // "Symbol with Name", 920 x 346
export const taglineLogoUrl = branding + 'ici-logo-tagline.png';  // full logo with the tagline

// Product logo with "Local 2.0" drawn into it, for the app after sign-in. Documents and signed-out screens use the official logo.
export const productLogoUrl = branding + 'ici-local-2-logo.png';
