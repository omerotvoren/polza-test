/** @type {import('next').NextConfig} */
const nextConfig = {
	// `pg` must stay a real Node dependency, not be bundled for the edge runtime.
	serverExternalPackages: ["pg"],
}

export default nextConfig
