// Reuses the Live lab lesson's control room and Nginx load balancer labs.
import liveInfra from "../lessons/live-infra.js";
import { LIVE } from "./common.js";

export default [
  { ...liveInfra.labs[0], title: LIVE + "Container control room" },
  { ...liveInfra.labs[1], title: LIVE + "Real Nginx load balancer" },
];
