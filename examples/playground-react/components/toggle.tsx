"use client";

import { useState } from "react";
import type { ReactNode } from "react";

export const Toggle = ({
  children,
  label,
}: {
  readonly children: ReactNode;
  readonly label: string;
}) => {
  const [shown, setShown] = useState(true);

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setShown(!shown);
        }}
      >
        {shown ? `Unmount ${label}` : `Mount ${label}`}
      </button>
      {shown ? children : null}
    </>
  );
};
