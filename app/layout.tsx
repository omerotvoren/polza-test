import type { Metadata } from "next"
import type { ReactNode } from "react"
import "./globals.css"

export const metadata: Metadata = {
	title: "Polza — companies",
	description: "Companies loaded from the internal API dump",
}

export default function RootLayout({ children }: { children: ReactNode }) {
	return (
		<html lang="ru">
			<body>{children}</body>
		</html>
	)
}
