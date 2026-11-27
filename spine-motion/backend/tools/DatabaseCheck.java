import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.Properties;

/** Read-only connection test using the same PostgreSQL driver as the application. */
public class DatabaseCheck {
    public static void main(String[] args) {
        String host = System.getenv("DB_HOST");
        String port = System.getenv("DB_PORT");
        String database = System.getenv("DB_NAME");
        String user = System.getenv("DB_USER");
        String password = System.getenv("DB_PASSWORD");
        if (host == null || port == null || database == null || user == null
                || password == null || password.isBlank()) {
            System.err.println("Missing database environment variables. Use start-backend.ps1.");
            System.exit(2);
        }
        String url = "jdbc:postgresql://" + host + ":" + port + "/" + database
                + "?sslmode=" + System.getenv().getOrDefault("DB_SSLMODE", "require")
                + "&connectTimeout=10";
        Properties credentials = new Properties();
        credentials.setProperty("user", user);
        credentials.setProperty("password", password);
        try (Connection connection = DriverManager.getConnection(url, credentials);
             Statement statement = connection.createStatement();
             ResultSet result = statement.executeQuery(
                     "SELECT current_database(), current_user, "
                     + "has_database_privilege(current_user, current_database(), 'CREATE'), "
                     + "to_regnamespace('spine_motion') IS NOT NULL")) {
            result.next();
            System.out.println("[OK] PostgreSQL authentication and query succeeded.");
            System.out.println("Database: " + result.getString(1));
            System.out.println("Database role: " + result.getString(2));
            System.out.println("Can create schema: " + result.getBoolean(3));
            System.out.println("Clinic schema exists: " + result.getBoolean(4));
            if (!result.getBoolean(3) && !result.getBoolean(4)) {
                System.err.println("[ERROR] Database role cannot create the required clinic schema.");
                System.exit(3);
            }
        } catch (SQLException error) {
            System.err.println("[DATABASE ERROR] SQLState: " + error.getSQLState());
            for (Throwable cause = error; cause != null; cause = cause.getCause()) {
                String message = String.valueOf(cause.getMessage()).replace(password, "[REDACTED]");
                System.err.println(cause.getClass().getSimpleName() + ": " + message);
            }
            String errMsg = String.valueOf(error.getMessage());
            if (errMsg.contains("tenant/user") && errMsg.contains("not found")) {
                System.err.println("\n[SUPABASE NOTE] 'tenant/user not found' indicates one of the following:");
                System.err.println("1. Your Supabase project is PAUSED. Free tier Supabase projects pause after 7 days of inactivity. Go to https://supabase.com/dashboard and click 'Restore project'.");
                System.err.println("2. Your Session pooler Host or User does not match your active Supabase project. Check Supabase Dashboard > Connect > Session pooler.");
            } else if (errMsg.contains("password authentication failed")) {
                System.err.println("\n[SUPABASE NOTE] Incorrect database password. Check your Supabase database password in Project Settings > Database.");
            }
            System.exit(4);
        }
    }
}
