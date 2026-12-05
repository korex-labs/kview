import { useEffect, useState } from "react";
import { Box, Tooltip } from "@mui/material";
import base from "../assets/logo.svg";
import christmas from "../assets/seasonal/christmas.svg";
import newYear from "../assets/seasonal/new-year.svg";
import halloween from "../assets/seasonal/halloween.svg";
import easter from "../assets/seasonal/easter.svg";
import heart from "../assets/seasonal/heart.svg";
import mimosa from "../assets/seasonal/mimosa.svg";
import candle from "../assets/seasonal/candle.svg";
import sysadmin from "../assets/seasonal/sysadmin.svg";
import programmer from "../assets/seasonal/programmer.svg";
import { seasonalLogo } from "../seasonalLogo";

import birthday from "../assets/seasonal/birthday.svg";

const overlays = {
  birthday: [birthday, "kview’s birthday · v1.0.0 on February 13, 2026"],
  candle: [candle, "Kubernetes birthday"], sysadmin: [sysadmin, "System Administrator Appreciation Day"], programmer: [programmer, "Day of the Programmer"],
  christmas: [christmas, "Christmas season"], "new-year": [newYear, "New Year season"], halloween: [halloween, "Halloween season"],
  easter: [easter, "Western Easter season"], heart: [heart, "Valentine’s Day season"], mimosa: [mimosa, "International Women’s Day season"],
} as const;

function SeasonalOverlay() {
  const [season, setSeason] = useState(() => seasonalLogo(new Date()));
  useEffect(() => {
    let timer: number;
    function refresh() {
      window.clearTimeout(timer);
      const now = new Date();
      setSeason(seasonalLogo(now));
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      timer = window.setTimeout(refresh, midnight.getTime() - now.getTime());
    }
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  if (!season) return null;
  const [src, label] = overlays[season];
  return <Tooltip title={label}>
    <Box component="span" role="img" tabIndex={0} aria-label={label} sx={{ position: "absolute", inset: 0 }}>
      <img src={src} alt="" width={42} height={42} />
    </Box>
  </Tooltip>;
}

export default function HeaderLogo({ seasonal }: { seasonal: boolean }) {
  return (
    <Box component="span" sx={{ position: "relative", width: 42, height: 42, mr: 1.25, flex: "0 0 auto" }}>
      <img src={base} alt="" width={42} height={42} />
      {seasonal && <SeasonalOverlay />}
    </Box>
  );
}
