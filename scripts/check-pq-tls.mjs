import { connect } from "node:tls";

const group = "X25519MLKEM768";
const target = URL.parse(process.argv[2] ?? "https://smotu.fr");

if (
  !target || target.protocol !== "https:" ||
  target.username || target.password ||
  target.pathname !== "/" || target.search || target.hash
) {
  console.error("Indique une origine HTTPS, par exemple https://smotu.fr.");
  process.exit(1);
}

try {
  const socket = await new Promise((resolve, reject) => {
    const connection = connect({
      host: target.hostname,
      port: Number(target.port || 443),
      servername: target.hostname,
      minVersion: "TLSv1.3",
      maxVersion: "TLSv1.3",
      // Une seule offre, sans ticket de session ni groupe de repli.
      ecdhCurve: group,
      rejectUnauthorized: true,
    });
    connection.once("secureConnect", () => resolve(connection));
    connection.once("error", reject);
    connection.setTimeout(10_000, () => {
      connection.destroy(new Error("Délai de connexion TLS dépassé."));
    });
  });

  console.log(`${target.origin} accepte TLS 1.3 avec ${group} et présente un certificat valide.`);
  socket.destroy();
} catch (error) {
  console.error(`Échec TLS 1.3 ${group} pour ${target.origin}. ${error.message}`);
  process.exitCode = 1;
}
