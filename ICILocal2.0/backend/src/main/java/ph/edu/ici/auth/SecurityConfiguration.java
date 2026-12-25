package ph.edu.ici.auth;

import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.springframework.context.annotation.*;
import org.springframework.security.config.annotation.method.configuration.EnableMethodSecurity;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.header.writers.ReferrerPolicyHeaderWriter.ReferrerPolicy;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;

@Configuration
@EnableMethodSecurity
public class SecurityConfiguration {
    @Bean PasswordEncoder passwords(){return new BCryptPasswordEncoder(12);}
    @Bean SecurityFilterChain security(HttpSecurity http,JwtAuthenticationFilter jwt) throws Exception {
        return http.csrf(csrf->csrf.disable())
            .sessionManagement(session->session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
            .requestCache(cache->cache.disable()).formLogin(form->form.disable()).httpBasic(basic->basic.disable())
            .authorizeHttpRequests(auth->auth.requestMatchers("/api/auth/login","/api/public/enrollment/**","/api/public/environment","/api/public/health","/error").permitAll().anyRequest().authenticated())
            .exceptionHandling(errors->errors.authenticationEntryPoint((request,response,exception)->unauthorized(response))
                .accessDeniedHandler((request,response,exception)->{
                    response.setStatus(403);response.setContentType("application/problem+json");
                    response.getWriter().write("{\"status\":403,\"title\":\"Forbidden\",\"detail\":\"Your account is not authorized for this action.\"}");
                }))
            .headers(headers->headers
                .cacheControl(cache->{})
                .contentTypeOptions(options->{})
                .frameOptions(frame->frame.deny())
                // This service only returns JSON, PDFs and CSV; it never renders pages. The page-level policy for the web app
                // belongs to the reverse proxy that serves it (see docs/tls-and-reverse-proxy.md).
                .contentSecurityPolicy(csp->csp.policyDirectives("frame-ancestors 'none'; base-uri 'none'; form-action 'none'"))
                .referrerPolicy(referrer->referrer.policy(ReferrerPolicy.NO_REFERRER))
                .permissionsPolicyHeader(permissions->permissions.policy("camera=(), microphone=(), geolocation=(), payment=(), usb=()"))
                // Sent on every response: browsers ignore it over plain HTTP, and the app sits behind a TLS proxy on a loopback
                // port, where Spring cannot tell the original request was HTTPS. includeSubDomains is left off on purpose.
                .httpStrictTransportSecurity(hsts->hsts.requestMatcher(org.springframework.security.web.util.matcher.AnyRequestMatcher.INSTANCE).maxAgeInSeconds(31536000)))
            .addFilterBefore(jwt,UsernamePasswordAuthenticationFilter.class).build();
    }
    static void unauthorized(HttpServletResponse response) throws IOException {
        response.setStatus(401);response.setHeader("WWW-Authenticate","Bearer");response.setHeader("Cache-Control","no-store");
        response.setContentType("application/problem+json");
        response.getWriter().write("{\"status\":401,\"title\":\"Unauthorized\",\"detail\":\"Sign in with a valid, unexpired token.\"}");
    }
}
