import type { Metadata } from "next";
import type { ReactNode } from "react";

import "./app.css";

export const metadata: Metadata = {
  title: "Account · sendwich Next.js example",
};

const RootLayout = ({ children }: { readonly children: ReactNode }) => (
  <html lang="en">
    <body>{children}</body>
  </html>
);

export default RootLayout;
