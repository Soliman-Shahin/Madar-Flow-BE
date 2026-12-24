import passport from 'passport';
import { Strategy as GoogleStrategy } from 'passport-google-oauth20';
import { User } from '../models';
import { UserService } from '../services/user.service';
import { normalizeEmail } from '../shared/email';
import dotenv from 'dotenv';
import logger from '../utils/logger';
import { hasStoredAvatar, resolveGoogleAvatar } from '../utils/avatar.util';

// Initialize dotenv to use environment variables
dotenv.config();

//  sign up with google
passport.use(
  new GoogleStrategy(
    {
      clientID: process.env.GOOGLE_CLIENT_ID!,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
      callbackURL: process.env.GOOGLE_CALLBACK_URL!,
    },
    async (accessToken, refreshToken, profile, done) => {
      try {
        // 1) If user already connected Google before, fetch by socialId
        const existingBySocial = await User.findOne({ socialId: profile.id });
        if (existingBySocial) {
          // Optionally refresh image/username if missing
          const photo =
            (profile.photos && profile.photos[0]?.value) || undefined;
          let updated = false;
          if (!existingBySocial.username && profile.displayName) {
            existingBySocial.username = profile.displayName;
            updated = true;
          }
          if (!hasStoredAvatar(existingBySocial.image) && photo) {
            existingBySocial.image = await resolveGoogleAvatar(photo);
            updated = true;
          }
          if (updated) await existingBySocial.save();
          const google = (profile as any)._json;
          if (
            google?.email_verified === true &&
            normalizeEmail(google.email) === existingBySocial.email
          )
            await UserService.proveEmail(existingBySocial);
          return done(null, existingBySocial);
        }

        // 2) Otherwise, try to find an existing account by email and link it
        const email =
          (profile as any)._json?.email || profile.emails?.[0]?.value;
        if (email) {
          // The e-mail names the account to link or create: Google has to have proven it.
          if ((profile as any)._json?.email_verified !== true)
            return done(null, false);
          const existingByEmail = await UserService.findByEmail(email);
          if (existingByEmail) {
            existingByEmail.socialId = profile.id;
            const photo =
              (profile.photos && profile.photos[0]?.value) || undefined;
            if (!existingByEmail.username && profile.displayName)
              existingByEmail.username = profile.displayName;
            if (!hasStoredAvatar(existingByEmail.image) && photo)
              existingByEmail.image = await resolveGoogleAvatar(photo);
            await UserService.proveEmail(existingByEmail);
            await existingByEmail.save();
            return done(null, existingByEmail);
          }
        }

        // New accounts are created only by the callback after consent is checked.
        return done(null, {
          pendingGoogleProfile: {
            socialId: profile.id,
            signupType: profile.provider,
            email,
            username: profile.displayName,
            image:
              (profile.photos && profile.photos[0]?.value) || 'profile.png',
          },
        } as any);
      } catch (err: unknown) {
        const error = err as Error;
        logger.error('Google OAuth failed');
        done(error);
      }
    }
  )
);

passport.serializeUser((user, done) => {
  done(null, user);
});

passport.deserializeUser((obj: Express.User, done) => {
  done(null, obj);
});
