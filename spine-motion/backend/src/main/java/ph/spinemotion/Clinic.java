package ph.spinemotion;

import org.jspecify.annotations.NonNull;
import org.springframework.boot.*;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.security.autoconfigure.UserDetailsServiceAutoConfiguration;
import org.springframework.context.annotation.*;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.boot.sql.init.dependency.DependsOnDatabaseInitialization;
import org.springframework.http.HttpMethod;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import jakarta.servlet.DispatcherType;

@SpringBootApplication(exclude = UserDetailsServiceAutoConfiguration.class)
@EnableScheduling
public class Clinic {

    public static void main(String @NonNull [] args) {
        SpringApplication.run(Clinic.class, args);
    }

    @Bean
    PasswordEncoder encoder() {
        return new BCryptPasswordEncoder();
    }

    // Spring Security protects the API; the controller checks the live role and record ownership.
    @Bean
    HttpSessionSecurityContextRepository sessionRepository() {
        return new HttpSessionSecurityContextRepository();
    }

    @Bean
    SecurityFilterChain security(HttpSecurity http, HttpSessionSecurityContextRepository sessions) throws Exception {
        return http
            .securityContext(context -> context.securityContextRepository(sessions).requireExplicitSave(true))
            .authorizeHttpRequests(auth -> auth
                .dispatcherTypeMatchers(DispatcherType.ERROR).permitAll()
                .requestMatchers(HttpMethod.GET, "/api/health").permitAll()
                .requestMatchers("/api/csrf", "/api/login", "/api/register").permitAll()
                .requestMatchers(HttpMethod.GET, "/api/activation").permitAll()
                .requestMatchers(HttpMethod.POST, "/api/activation").permitAll()
                .requestMatchers(HttpMethod.DELETE, "/api/activation").permitAll()
                .requestMatchers("/api/**").authenticated()
                .anyRequest().denyAll())
            .exceptionHandling(errors -> errors
                .authenticationEntryPoint((request, response, exception) -> {
                    response.setStatus(401);
                    response.setContentType("application/json");
                    response.getWriter().write("{\"message\":\"Please sign in\"}");
                })
                .accessDeniedHandler((request, response, exception) -> {
                    response.setStatus(403);
                    response.setContentType("application/json");
                    response.getWriter().write("{\"message\":\"Access denied or security token expired. Please retry.\"}");
                }))
            .formLogin(form -> form.disable())
            .httpBasic(basic -> basic.disable())
            .logout(logout -> logout.disable())
            .build();
    }

    @Bean
    @DependsOnDatabaseInitialization
    ApplicationRunner bootstrap(JdbcTemplate db, PasswordEncoder enc) {
        return (args) -> {
            String pass = System.getenv("CLINIC_ADMIN_PASSWORD");
            if (db.queryForObject("SELECT COUNT(*) FROM users WHERE role='OWNER'", Long.class) == 0) {
                if (pass == null || pass.length() < 12 || pass.getBytes(java.nio.charset.StandardCharsets.UTF_8).length > 72) throw new IllegalStateException("No owner account exists. Run start-backend.ps1 -InitializeOwner with a password of 12 characters minimum and 72 UTF-8 bytes maximum. Existing owners are never reset.");
                db.update("INSERT INTO users(username,name,role,active,password_hash) VALUES (\'owner\',\'Clinic Owner\',\'OWNER\',true,?)", enc.encode(pass));
            }
        };
    }
}
